use crate::{normalized, storage, Catalog};
use anyhow::Result;
use sqlx::Row;
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

impl Catalog {
    #[cfg(windows)]
    pub(crate) async fn resolve_reference_locked(
        &self,
        id: &str,
        old: &str,
        expected: &str,
    ) -> Result<Option<storage::ResolvedIdentity>> {
        let path = PathBuf::from(old);
        let key = expected.to_string();
        match tokio::task::spawn_blocking(move || storage::resolve_identity(&path, &key)).await? {
            Ok(found) => Ok(found),
            Err(error) => {
                self.mark_reference_uncertain(id, old, expected).await?;
                Err(error.context(format!("画像の参照先を確認できません: {old}。使用中のアプリを確認して再試行してください")))
            }
        }
    }

    #[cfg(windows)]
    async fn mark_reference_uncertain(&self, id: &str, old: &str, expected: &str) -> Result<()> {
        sqlx::query(
            "UPDATE assets SET missing=1 WHERE id=? AND path=? AND identity=? AND missing=0",
        )
        .bind(id)
        .bind(old)
        .bind(expected)
        .execute(&self.db)
        .await?;
        Ok(())
    }
    /// Called with the mutation read guard and identity gate held. Only the
    /// reference changes; neither original file is moved, copied, or modified.
    #[cfg(windows)]
    pub(crate) async fn adopt_location_locked(
        &self,
        id: &str,
        old: &str,
        expected: &str,
        found: &storage::ResolvedIdentity,
    ) -> Result<bool> {
        let path = &found.path;
        if path.starts_with(&self.directory) {
            return Ok(false);
        }
        let new = path.to_string_lossy().to_string();
        if old == new {
            return Ok(false);
        }
        let Some(row) =
            sqlx::query("SELECT name,tags,note FROM assets WHERE id=? AND path=? AND identity=?")
                .bind(id)
                .bind(old)
                .bind(expected)
                .fetch_optional(&self.db)
                .await?
        else {
            return Ok(false);
        };
        let same_location = Path::new(old).canonicalize().is_ok_and(|p| p == *path);
        // Separate hard links have one File ID. A surviving old link must keep
        // its own reference instead of being silently combined with another.
        if !same_location && storage::identity(Path::new(old)).as_deref() == Some(expected) {
            return Ok(false);
        }
        if storage::identity(path).as_deref() != Some(expected) {
            return Ok(false);
        }
        let mut tx = self.db.begin().await?;
        let occupied: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE path=? AND id<>?)")
                .bind(&new)
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        if occupied {
            return Ok(false);
        }
        let changed = sqlx::query(
            "UPDATE assets SET path=?,missing=0,search=? WHERE id=? AND path=? AND identity=?",
        )
        .bind(&new)
        .bind(normalized(&format!(
            "{} {new} {} {}",
            row.get::<String, _>("name"),
            row.get::<String, _>("tags"),
            row.get::<String, _>("note")
        )))
        .bind(id)
        .bind(old)
        .bind(expected)
        .execute(&mut *tx)
        .await?
        .rows_affected()
            > 0;
        if changed && !same_location {
            sqlx::query("INSERT INTO external_locations(id,asset_id,old_path,identity,created_ms) VALUES(?,?,?,?,?)")
                .bind(uuid::Uuid::new_v4().to_string()).bind(id).bind(old).bind(expected)
                .bind(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs_f64()*1000.)
                .execute(&mut *tx).await?;
            self.has_location_history.store(true, Ordering::Relaxed);
        }
        tx.commit().await?;
        Ok(changed)
    }

    /// Before an in-place overwrite is accepted, check whether the former File
    /// ID still exists elsewhere on the same volume (including outside roots).
    #[cfg(windows)]
    pub(crate) async fn recover_displaced_locked(
        &self,
        path: &str,
        current: &Option<String>,
        metadata: &std::fs::Metadata,
        modified: &str,
    ) -> Result<bool> {
        let row = sqlx::query(
            "SELECT id,identity,size,modified,deleted_ms,purged FROM assets WHERE path=?",
        )
        .bind(path)
        .fetch_optional(&self.db)
        .await?;
        if let Some(row) = row {
            if let Some(expected) = row.get::<Option<String>, _>("identity") {
                if current.as_deref() != Some(&expected) {
                    let id: String = row.get("id");
                    let found = self.resolve_reference_locked(&id, path, &expected).await;
                    if found
                        .as_ref()
                        .is_err_and(|error| error.is::<storage::IdentityVolumeUnavailable>())
                        && row.get::<Option<f64>, _>("deleted_ms").is_none()
                        && !row.get::<bool, _>("purged")
                        && row.get::<i64, _>("size") == metadata.len() as i64
                        && row.get::<String, _>("modified") == modified
                        && crate::serial_relink::inspect_serial_change(
                            Path::new(path),
                            &expected,
                            Some((metadata.len() as i64, modified)),
                        )
                        .is_some()
                    {
                        self.serial_relink_available.store(true, Ordering::Relaxed);
                        return Ok(false);
                    }
                    if let Some(found) = found? {
                        if !self
                            .adopt_location_locked(&id, path, &expected, &found)
                            .await?
                        {
                            self.mark_reference_uncertain(&id, path, &expected).await?;
                            anyhow::bail!("移動先は別の登録項目と競合しています。再リンクで参照先を確認してください");
                        }
                    }
                }
            }
        }
        Ok(true)
    }

    /// Bounded pages, cancellable between files. Inspect without blocking manual
    /// metadata edits; reacquire guards and verify the DB snapshot before commit.
    pub(crate) async fn recover_file_locations(
        &self,
        cancel: &AtomicBool,
    ) -> Result<crate::recovery::RecoveryReport> {
        self.recover_files_scoped(cancel, None, None).await
    }
    pub(crate) async fn recover_files_scoped(
        &self,
        cancel: &AtomicBool,
        scope: Option<&crate::recovery::ReferenceScope>,
        progress: Option<&(dyn Fn(u32, u32) + Sync)>,
    ) -> Result<crate::recovery::RecoveryReport> {
        let mut recovered = crate::recovery::RecoveryReport::default();
        #[cfg(windows)]
        {
            let scopes: Vec<_> = match scope {
                Some(scope) => scope
                    .hints
                    .chunks(128)
                    .map(|hints| {
                        Some(crate::recovery::ReferenceScope {
                            hints: hints.to_vec(),
                        })
                    })
                    .collect(),
                None => vec![None],
            };
            let mut total = 0u32;
            for scope in &scopes {
                let mut query = sqlx::QueryBuilder::new("SELECT count(*) FROM assets WHERE 1");
                if let Some(scope) = scope {
                    query.push(" AND ");
                    scope.sql(&mut query);
                }
                let count: i64 = query.build_query_scalar().fetch_one(&self.db).await?;
                total = total.saturating_add(count.min(u32::MAX as i64) as u32);
            }
            let mut checked = 0u32;
            if let Some(progress) = progress {
                progress(checked, total);
            }
            for scope in scopes {
                let mut cursor = 0i64;
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let mut query = sqlx::QueryBuilder::new(
                        "SELECT rowid,id,path,identity,size,modified,deleted_ms,purged FROM assets WHERE rowid>",
                    );
                    query.push_bind(cursor);
                    if let Some(scope) = &scope {
                        query.push(" AND ");
                        scope.sql(&mut query);
                    }
                    query.push(" ORDER BY rowid LIMIT 256");
                    let rows = query.build().fetch_all(&self.db).await?;
                    if rows.is_empty() {
                        break;
                    }
                    cursor = rows.last().unwrap().get("rowid");
                    let count = rows.len() as u32;
                    let candidates = rows
                        .iter()
                        .filter_map(|row| {
                            row.get::<Option<String>, _>("identity").map(|key| {
                                (
                                    row.get::<String, _>("id"),
                                    PathBuf::from(row.get::<String, _>("path")),
                                    key,
                                )
                            })
                        })
                        .collect::<Vec<_>>();
                    // The common case needs only metadata. Inspect a bounded
                    // page in one blocking task instead of 100,000 round trips
                    // through the blocking scheduler during an unchanged scan.
                    let unchanged = tokio::task::spawn_blocking(move || {
                        candidates
                            .into_iter()
                            .filter_map(|(id, path, key)| {
                                (storage::identity(&path).as_deref() == Some(&key)).then_some(id)
                            })
                            .collect::<std::collections::HashSet<_>>()
                    })
                    .await?;
                    for row in rows {
                        if cancel.load(Ordering::Relaxed) {
                            return Ok(recovered);
                        }
                        let Some(expected) = row.get::<Option<String>, _>("identity") else {
                            continue;
                        };
                        if unchanged.contains(&row.get::<String, _>("id")) {
                            continue;
                        }
                        let old: String = row.get("path");
                        let old_path = PathBuf::from(&old);
                        let key = expected.clone();
                        let asset = (row.get::<Option<f64>, _>("deleted_ms").is_none()
                            && !row.get::<bool, _>("purged"))
                        .then(|| (row.get::<i64, _>("size"), row.get::<String, _>("modified")));
                        let (found, serial_change) = tokio::task::spawn_blocking(move || {
                            let found = storage::resolve_identity(&old_path, &key);
                            let serial_change = found.as_ref().is_err_and(|error| {
                                error.is::<storage::IdentityVolumeUnavailable>()
                            }) && asset.is_some_and(|(size, modified)| {
                                crate::serial_relink::inspect_serial_change(
                                    &old_path,
                                    &key,
                                    Some((size, &modified)),
                                )
                                .is_some()
                            });
                            (found, serial_change)
                        })
                        .await?;
                        let found = match found {
                            Ok(found) => found,
                            Err(error) => {
                                let _mutation = self.mutation_gate.read().await;
                                let _identity = self.identity_gate.lock().await;
                                self.mark_reference_uncertain(
                                    &row.get::<String, _>("id"),
                                    &old,
                                    &expected,
                                )
                                .await?;
                                if serial_change {
                                    self.serial_relink_available.store(true, Ordering::Relaxed);
                                    recovered.pending_serial_relinks.push(PathBuf::from(old));
                                } else {
                                    recovered.failure(old, format!("画像の参照先を確認できません。使用中のアプリを確認して再試行してください: {error:#}"));
                                }
                                continue;
                            }
                        };
                        if let Some(found) = found {
                            let _mutation = self.mutation_gate.read().await;
                            let _identity = self.identity_gate.lock().await;
                            if self
                                .adopt_location_locked(
                                    &row.get::<String, _>("id"),
                                    &old,
                                    &expected,
                                    &found,
                                )
                                .await?
                            {
                                recovered.previous.push(PathBuf::from(&old));
                                recovered.paths.push(found.path.clone());
                            }
                        }
                    }
                    checked = checked.saturating_add(count);
                    if let Some(progress) = progress {
                        progress(checked, total.max(checked));
                    }
                }
            }
        }
        #[cfg(not(windows))]
        let _ = (cancel, scope, progress);
        Ok(recovered)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[tokio::test]
    async fn paged_identity_checks_report_progress_and_still_recover_a_moved_file() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let images = temp.path().join("images");
        std::fs::create_dir(&images)?;
        let seed = images.join("000.png");
        image::RgbaImage::new(12, 17).save(&seed)?;
        let cat = Catalog::open(&temp.path().join("data")).await?;
        for number in 0..520 {
            let path = images.join(format!("{number:03}.png"));
            if number != 0 {
                std::fs::copy(&seed, &path)?;
            }
            cat.index(path.canonicalize()?, false).await?;
        }
        let id = cat
            .query("000.png".into(), 0, None)
            .await?
            .items
            .remove(0)
            .id;
        cat.update(
            id.clone(),
            "表示名".into(),
            "保持するタグ".into(),
            "保持するメモ".into(),
            4,
        )
        .await?;
        let moved = temp.path().join("移動した画像.png");
        std::fs::rename(&seed, &moved)?;
        std::fs::remove_file(images.join("519.png"))?;
        let observations = Mutex::new(Vec::new());
        let report = cat
            .recover_files_scoped(
                &AtomicBool::new(false),
                None,
                Some(&|done, total| {
                    observations.lock().unwrap().push((done, total));
                }),
            )
            .await?;
        assert_eq!(report.failure_count, 0);
        assert_eq!(report.paths, [moved.canonicalize()?]);
        let events = observations.into_inner().unwrap();
        assert_eq!(events.first(), Some(&(0, 520)));
        assert_eq!(events.last(), Some(&(520, 520)));
        assert!(events.windows(2).all(|pair| pair[0].0 <= pair[1].0));
        assert!(events.iter().all(|(done, total)| done <= total));
        let recovered = cat.asset(&id).await?;
        assert_eq!(recovered.path, moved.canonicalize()?.to_string_lossy());
        assert_eq!(recovered.tags, "保持するタグ");
        assert_eq!(recovered.note, "保持するメモ");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM assets")
                .fetch_one(&cat.db)
                .await?,
            520
        );
        Ok(())
    }
}
