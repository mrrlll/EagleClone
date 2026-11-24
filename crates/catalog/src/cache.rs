use crate::Catalog;
use anyhow::{ensure, Result};
use serde::Serialize;
use sqlx::Row;
use std::{
    collections::HashMap,
    path::Path,
    sync::atomic::Ordering,
    time::{SystemTime, UNIX_EPOCH},
};
pub const DEFAULT_LIMIT: u64 = 5 * 1024 * 1024 * 1024;
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct CacheStats {
    pub bytes: f64,
    pub files: u32,
    pub limit: f64,
    pub evicted: u32,
}
fn now() -> Result<f64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64())
}
impl Catalog {
    pub(crate) async fn record_cache(&self, path: &Path, asset_id: &str, kind: &str) -> Result<()> {
        ensure!(path.starts_with(&self.cache), "管理対象外のキャッシュです");
        let bytes = tokio::fs::metadata(path).await?.len();
        let key = path.to_string_lossy();
        let inserted = sqlx::query("INSERT OR IGNORE INTO cache_files VALUES(?,?,?,?,?)")
            .bind(key.as_ref())
            .bind(asset_id)
            .bind(kind)
            .bind(now()?)
            .bind(bytes as i64)
            .execute(&self.db)
            .await?;
        if inserted.rows_affected() > 0 {
            self.cache_bytes.fetch_add(bytes, Ordering::Relaxed);
        }
        sqlx::query("UPDATE cache_files SET last_used=?,bytes=? WHERE path=?")
            .bind(now()?)
            .bind(bytes as i64)
            .bind(key.as_ref())
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub async fn touch_cache(&self, ids: &[String]) -> Result<()> {
        ensure!(ids.len() <= 256, "一度に扱える画像は256件までです");
        if ids.is_empty() {
            return Ok(());
        }
        let mut q = sqlx::QueryBuilder::new("UPDATE cache_files SET last_used=");
        q.push_bind(now()?).push(" WHERE asset_id IN (");
        let mut items = q.separated(",");
        for id in ids {
            items.push_bind(id.clone());
        }
        items.push_unseparated(")");
        q.build().execute(&self.db).await?;
        Ok(())
    }
    pub async fn cache_stats(&self) -> Result<CacheStats> {
        let files: i64 = sqlx::query_scalar("SELECT count(*) FROM cache_files")
            .fetch_one(&self.db)
            .await?;
        Ok(CacheStats {
            bytes: self.cache_bytes.load(Ordering::Relaxed) as f64,
            files: files as u32,
            limit: DEFAULT_LIMIT as f64,
            evicted: 0,
        })
    }
    pub async fn maybe_maintain_cache(&self) -> Result<()> {
        if self.cache_bytes.load(Ordering::Relaxed) > DEFAULT_LIMIT {
            self.maintain_cache(DEFAULT_LIMIT).await?;
        }
        Ok(())
    }
    pub async fn maintain_cache(&self, limit: u64) -> Result<CacheStats> {
        let _guard = self.cache_gate.write().await;
        let rows = sqlx::query("SELECT path,last_used FROM cache_files")
            .fetch_all(&self.db)
            .await?;
        let access: HashMap<String, f64> = rows
            .into_iter()
            .map(|r| (r.get("path"), r.get("last_used")))
            .collect();
        let cache = self.cache.clone();
        let clock = now()?;
        let mut files = tokio::task::spawn_blocking(move || -> Result<Vec<_>> {
            let mut files = vec![];
            for entry in std::fs::read_dir(cache)? {
                let entry = entry?;
                if !entry.file_type()?.is_file() {
                    continue;
                }
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if !(name.ends_with(".png")
                    || name.ends_with(".audio.wav")
                    || name.ends_with(".audio.partial.wav")
                    || name.ends_with(".waveform"))
                {
                    continue;
                }
                let meta = entry.metadata()?;
                if name.ends_with(".partial.png")
                    || name.ends_with(".audio.partial.wav")
                    || name.ends_with(".partial.waveform")
                {
                    if clock - meta.modified()?.duration_since(UNIX_EPOCH)?.as_secs_f64() > 86400.0
                    {
                        std::fs::remove_file(path)?;
                    }
                    continue;
                }
                let key = path.to_string_lossy().to_string();
                let last = access.get(&key).copied().unwrap_or(-1.0);
                files.push((path, key, last, meta.len()));
            }
            Ok(files)
        })
        .await??;
        files.sort_by(|a, b| a.2.total_cmp(&b.2).then(a.1.cmp(&b.1)));
        let mut total: u64 = files.iter().map(|f| f.3).sum();
        let mut evicted = 0;
        let mut count = files.len() as u32;
        let mut existing = std::collections::HashSet::new();
        for (path, key, last, len) in files {
            if last < 0.0 || total > limit {
                match tokio::fs::remove_file(&path).await {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
                total = total.saturating_sub(len);
                count -= 1;
                evicted += 1;
                let mut tx = self.db.begin().await?;
                sqlx::query("UPDATE assets SET thumbnail=NULL WHERE thumbnail=?")
                    .bind(&key)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("DELETE FROM cache_files WHERE path=?")
                    .bind(&key)
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await?;
            } else {
                existing.insert(key);
            }
        }
        // Remove stale index entries without treating missing cache as missing originals.
        let paths: Vec<String> = sqlx::query_scalar("SELECT path FROM cache_files")
            .fetch_all(&self.db)
            .await?;
        let mut tx = self.db.begin().await?;
        for path in paths {
            if !existing.contains(&path) {
                sqlx::query("DELETE FROM cache_files WHERE path=?")
                    .bind(&path)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("UPDATE assets SET thumbnail=NULL WHERE thumbnail=?")
                    .bind(path)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        self.cache_bytes.store(total, Ordering::Relaxed);
        Ok(CacheStats {
            bytes: total as f64,
            files: count,
            limit: limit as f64,
            evicted,
        })
    }
}

#[cfg(test)]
mod audio_cache_tests {
    use super::*;
    #[tokio::test]
    async fn converted_audio_obeys_cache_limit_without_removing_originals()->Result<()> {
        let dir=tempfile::tempdir()?;
        let original=dir.path().join("original.png");image::RgbaImage::from_pixel(2,2,image::Rgba([10,20,30,255])).save(&original)?;
        let original_bytes=std::fs::read(&original)?;
        let cat=Catalog::open(&dir.path().join("library")).await?;
        cat.register(vec![original.to_string_lossy().into()]).await?;
        let asset=cat.query("".into(),0,None).await?.items.remove(0);
        let audio=cat.cache.join(format!("{}-test.audio.wav",asset.id));
        std::fs::write(&audio,b"cached audio")?;cat.record_cache(&audio,&asset.id,"preview").await?;
        cat.maintain_cache(u64::MAX).await?;assert!(audio.exists());
        cat.maintain_cache(0).await?;assert!(!audio.exists());
        assert_eq!(std::fs::read(original)?,original_bytes);assert!(!cat.asset(&asset.id).await?.missing);Ok(())
    }
}
