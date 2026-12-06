use crate::{storage, Catalog};
use anyhow::{ensure, Result};
use sqlx::Row;
use std::path::{Path, PathBuf};

pub(crate) fn plain_directory(path: &Path) -> bool {
    if storage::is_recycle_path(path) {
        return false;
    }
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let linked = meta.file_type().is_symlink();
    meta.is_dir() && !linked
}

fn source_matches(path: &Path, expected: &Option<String>) -> bool {
    if !plain_directory(path) || !path.canonicalize().is_ok_and(|p| p == path) {
        return false;
    }
    #[cfg(windows)]
    {
        expected
            .as_ref()
            .is_some_and(|id| storage::identity(path).as_ref() == Some(id))
    }
    #[cfg(not(windows))]
    {
        let _ = expected;
        true
    }
}

impl Catalog {
    pub(crate) async fn register_source(&self, raw: &Path) -> Result<PathBuf> {
        ensure!(
            plain_directory(raw),
            "フォルダが存在しないか、ジャンクションまたはシンボリックリンクです"
        );
        let path = raw.canonicalize()?;
        ensure!(
            !storage::is_recycle_path(&path),
            "ごみ箱内のフォルダは登録できません。先に復元してください"
        );
        ensure!(
            !path.starts_with(&self.directory),
            "アプリの管理フォルダは登録できません"
        );
        self.recover_source_locations().await?;
        let _mutation = self.mutation_gate.write().await;
        let _identity = self.identity_gate.lock().await;
        let _held = storage::hold_location(&path)?;
        let identity = storage::identity(&path);
        #[cfg(windows)]
        ensure!(identity.is_some(), "フォルダのFile IDを確認できません");
        let existing: Option<Option<String>> =
            sqlx::query_scalar("SELECT identity FROM sources WHERE path=?")
                .bind(path.to_string_lossy().as_ref())
                .fetch_optional(&self.db)
                .await?;
        if let Some(Some(expected)) = existing {
            if Some(&expected) != identity.as_ref() {
                #[cfg(windows)]
                {
                    let previous = path.clone();
                    ensure!(tokio::task::spawn_blocking(move || storage::resolve_identity(&previous, &expected)).await??.is_none(),
                        "登録済みフォルダの移動先が他の登録先と競合しています。再走査してから登録してください");
                }
            }
        }
        sqlx::query("INSERT INTO sources(path,identity) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET identity=excluded.identity")
            .bind(path.to_string_lossy().as_ref()).bind(identity).execute(&self.db).await?;
        Ok(path)
    }

    /// Invalid/missing roots remain exact notification targets, never recursive
    /// watches on a different directory that happens to reuse the old path.
    pub(crate) async fn source_states(&self) -> Result<Vec<(PathBuf, bool)>> {
        let rows = sqlx::query("SELECT path,identity FROM sources ORDER BY path")
            .fetch_all(&self.db)
            .await?;
        let roots: Vec<(PathBuf, Option<String>)> = rows
            .into_iter()
            .map(|row| {
                (
                    PathBuf::from(row.get::<String, _>("path")),
                    row.get("identity"),
                )
            })
            .collect();
        tokio::task::spawn_blocking(move || {
            Ok(roots
                .into_iter()
                .map(|(path, identity)| {
                    let valid = source_matches(&path, &identity);
                    (path, valid)
                })
                .collect())
        })
        .await?
    }

    pub(crate) async fn active_source_paths(&self) -> Result<Vec<PathBuf>> {
        Ok(self
            .source_states()
            .await?
            .into_iter()
            .filter_map(|(path, valid)| valid.then_some(path))
            .collect())
    }

    pub(crate) async fn recover_source_locations(&self) -> Result<crate::recovery::RecoveryReport> {
        self.recover_sources_scoped(None).await
    }
    pub(crate) async fn recover_sources_scoped(
        &self,
        scope: Option<&crate::recovery::ReferenceScope>,
    ) -> Result<crate::recovery::RecoveryReport> {
        let mut recovered = crate::recovery::RecoveryReport::default();
        #[cfg(windows)]
        {
            let rows = sqlx::query("SELECT path,identity FROM sources ORDER BY path")
                .fetch_all(&self.db)
                .await?;
            for row in rows {
                let old: String = row.get("path");
                if scope.is_some_and(|scope| !scope.overlaps(Path::new(&old))) {
                    continue;
                }
                let result: Result<Option<PathBuf>> = async {
                    let expected = row.get::<Option<String>, _>("identity");
                    let previous = PathBuf::from(&old);
                    let key = expected.clone();
                    let (unchanged, found, serial_change) =
                        tokio::task::spawn_blocking(move || {
                            if source_matches(&previous, &key) {
                                Ok((true, None, false))
                            } else if let Some(key) = key {
                                match storage::resolve_identity(&previous, &key) {
                                    Err(error)
                                        if error.is::<storage::IdentityVolumeUnavailable>()
                                            && crate::serial_relink::inspect_serial_change(
                                                &previous, &key, None,
                                            )
                                            .is_some() =>
                                    {
                                        Ok((false, None, true))
                                    }
                                    result => result.map(|found| (false, found, false)),
                                }
                            } else {
                                Ok((false, None, false))
                            }
                        })
                        .await??;
                    if serial_change {
                        self.serial_relink_available
                            .store(true, std::sync::atomic::Ordering::Relaxed);
                    }
                    if unchanged || serial_change {
                        return Ok(None);
                    }
                    // If the old object still exists, follow it. If it was deleted,
                    // keep monitoring the explicitly registered location when a
                    // plain directory returns there; do not reassign image metadata.
                    let fallback = if found.is_none() {
                        if !plain_directory(Path::new(&old)) {
                            return Ok(None);
                        }
                        Some(storage::hold_location(Path::new(&old))?)
                    } else {
                        None
                    };
                    let (destination, observed) = if let Some(found) = &found {
                        (found.path.clone(), expected.clone().unwrap())
                    } else {
                        let destination = Path::new(&old).canonicalize()?;
                        let observed = storage::identity_file(fallback.as_ref().unwrap())
                            .ok_or_else(|| {
                                anyhow::anyhow!("登録先のフォルダ識別子を確認できません")
                            })?;
                        (destination, observed)
                    };
                    if destination.starts_with(&self.directory) || !plain_directory(&destination) {
                        return Ok(None);
                    }
                    let _mutation = self.mutation_gate.read().await;
                    let _identity = self.identity_gate.lock().await;
                    let new = destination.to_string_lossy().to_string();
                    let mut tx = self.db.begin().await?;
                    let current: Option<Option<String>> =
                        sqlx::query_scalar("SELECT identity FROM sources WHERE path=?")
                            .bind(&old)
                            .fetch_optional(&mut *tx)
                            .await?;
                    if current.as_ref() != Some(&expected) {
                        return Ok(None);
                    }
                    let occupied: Option<Option<String>> =
                        sqlx::query_scalar("SELECT identity FROM sources WHERE path=?")
                            .bind(&new)
                            .fetch_optional(&mut *tx)
                            .await?;
                    if new != old && occupied.is_some() {
                        if occupied.flatten().as_ref() != Some(&observed) {
                            return Ok(None);
                        }
                        sqlx::query("DELETE FROM sources WHERE path=? AND identity IS ?")
                            .bind(&old)
                            .bind(&expected)
                            .execute(&mut *tx)
                            .await?;
                    } else {
                        sqlx::query(
                            "UPDATE sources SET path=?,identity=? WHERE path=? AND identity IS ?",
                        )
                        .bind(&new)
                        .bind(&observed)
                        .bind(&old)
                        .bind(&expected)
                        .execute(&mut *tx)
                        .await?;
                    }
                    tx.commit().await?;
                    Ok(Some(destination))
                }
                .await;
                match result {
                    Ok(Some(path)) => {
                        recovered.previous.push(PathBuf::from(&old));
                        recovered.paths.push(path);
                    }
                    Ok(None) => {}
                    Err(error) => recovered
                        .failure(old, format!("フォルダの参照先を確認できません: {error:#}")),
                }
            }
        }
        Ok(recovered)
    }
}

/// What unregistering a source would take out of the library.
#[derive(serde::Serialize, Debug, ts_rs::TS)]
pub struct SourceRemoval {
    /// Files that leave the library (their tags, notes and folder
    /// memberships go with them). Files on disk are never touched.
    pub assets: i64,
    /// A parent source that keeps the files of this folder registered.
    pub covered_by: Option<String>,
}

impl Catalog {
    /// Registered files under `source` that no other source covers.
    async fn files_only_in(&self, source: &str) -> Result<(Vec<String>, Option<String>)> {
        let root = PathBuf::from(source);
        let others: Vec<PathBuf> = sqlx::query_scalar::<_, String>("SELECT path FROM sources WHERE path<>?")
            .bind(source)
            .fetch_all(&self.db)
            .await?
            .into_iter()
            .map(PathBuf::from)
            .collect();
        let covered_by = others
            .iter()
            .find(|other| root.starts_with(other))
            .map(|p| p.to_string_lossy().to_string());
        if covered_by.is_some() {
            return Ok((vec![], covered_by));
        }
        // Prefix match in SQL, then exact path-component checks.
        let escaped = source.replace('^', "^^").replace('%', "^%").replace('_', "^_");
        let rows = sqlx::query(
            "SELECT id,path FROM assets WHERE path LIKE ? ESCAPE '^' OR path LIKE ? ESCAPE '^'",
        )
        .bind(format!(r"{escaped}\%"))
        .bind(format!("{escaped}/%"))
        .fetch_all(&self.db)
        .await?;
        let ids = rows
            .into_iter()
            .filter(|row| {
                let path = PathBuf::from(row.get::<String, _>("path"));
                path.starts_with(&root) && !others.iter().any(|other| path.starts_with(other))
            })
            .map(|row| row.get("id"))
            .collect();
        Ok((ids, None))
    }

    pub async fn source_removal(&self, source: &str) -> Result<SourceRemoval> {
        self.ensure_source(source).await?;
        let (ids, covered_by) = self.files_only_in(source).await?;
        Ok(SourceRemoval {
            assets: ids.len() as i64,
            covered_by,
        })
    }

    async fn ensure_source(&self, source: &str) -> Result<()> {
        let known: Option<String> = sqlx::query_scalar("SELECT path FROM sources WHERE path=?")
            .bind(source)
            .fetch_optional(&self.db)
            .await?;
        ensure!(
            known.is_some(),
            crate::error::AppError::new(
                crate::error::ErrorCode::NotFound,
                "参照元が見つかりません。一覧を更新してください"
            )
        );
        Ok(())
    }

    /// Stops watching `source` and takes its files out of the library, with
    /// their tags, notes, folder memberships and thumbnails. Files on disk are
    /// left alone; files another registered source covers stay.
    pub async fn remove_source(&self, source: &str) -> Result<u32> {
        let _mutation = self.mutation_gate.write().await;
        let _identity = self.identity_gate.lock().await;
        self.ensure_source(source).await?;
        let (ids, _) = self.files_only_in(source).await?;
        let mut tx = self.db.begin().await?;
        let mut thumbnails: Vec<String> = vec![];
        for chunk in ids.chunks(400) {
            let marks = vec!["?"; chunk.len()].join(",");
            let select = format!("SELECT path FROM cache_files WHERE asset_id IN ({marks})");
            let mut files = sqlx::query_scalar::<_, String>(&select);
            for id in chunk {
                files = files.bind(id);
            }
            thumbnails.extend(files.fetch_all(&mut *tx).await?);
            for table in ["DELETE FROM cache_files WHERE asset_id IN", "DELETE FROM assets WHERE id IN"] {
                let statement = format!("{table} ({marks})");
                let mut q = sqlx::query(&statement);
                for id in chunk {
                    q = q.bind(id);
                }
                q.execute(&mut *tx).await?;
            }
        }
        // The watcher follows the sources table (watch_revision trigger).
        sqlx::query("DELETE FROM sources WHERE path=?")
            .bind(source)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        for file in thumbnails {
            let _ = tokio::fs::remove_file(file).await;
        }
        Ok(ids.len() as u32)
    }
}
