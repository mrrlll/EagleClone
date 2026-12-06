use crate::Catalog;
use std::sync::atomic::Ordering;

#[derive(Default, serde::Serialize, ts_rs::TS)]
pub struct SerialRelinkPreview {
    pub files: u32,
    pub sources: u32,
    pub remaining_files: u32,
    pub revision: String,
}

impl Catalog {
    pub fn serial_relink_available(&self) -> bool {
        self.serial_relink_available.load(Ordering::Relaxed)
    }

    pub async fn serial_relink_preview(&self) -> anyhow::Result<SerialRelinkPreview> {
        #[cfg(windows)]
        return Ok(self.collect_serial_relinks(false).await?.0);
        #[cfg(not(windows))]
        Ok(SerialRelinkPreview::default())
    }

    pub async fn apply_serial_relinks(
        &self,
        revision: &str,
    ) -> anyhow::Result<SerialRelinkPreview> {
        #[cfg(windows)]
        {
            let _mutation = self.mutation_gate.write().await;
            let _identity = self.identity_gate.lock().await;
            let (preview, matches) = self.collect_serial_relinks(true).await?;
            anyhow::ensure!(
                preview.revision == revision && !matches.is_empty(),
                "再リンクの対象が変わりました。もう一度件数を確認してください"
            );
            let mut tx = self.db.begin().await?;
            for SerialMatch {
                reference, current, ..
            } in &matches
            {
                let updated = if let Some((id, size, modified)) = &reference.asset {
                    sqlx::query("UPDATE assets SET identity=?,missing=0 WHERE id=? AND path=? AND identity=? AND size=? AND modified=? AND missing=1 AND deleted_ms IS NULL AND purged=0")
                        .bind(current).bind(id).bind(&reference.path).bind(&reference.identity)
                        .bind(size).bind(modified).execute(&mut *tx).await?
                } else {
                    sqlx::query("UPDATE sources SET identity=? WHERE path=? AND identity=?")
                        .bind(current)
                        .bind(&reference.path)
                        .bind(&reference.identity)
                        .execute(&mut *tx)
                        .await?
                };
                anyhow::ensure!(
                    updated.rows_affected() == 1,
                    "参照先が変更されました。もう一度件数を確認してください"
                );
            }
            tx.commit().await?;
            self.serial_relink_available.store(false, Ordering::Relaxed);
            Ok(preview)
        }
        #[cfg(not(windows))]
        {
            let _ = revision;
            anyhow::bail!("この環境ではボリューム変更の再リンクを使用できません");
        }
    }
}

#[cfg(windows)]
struct Reference {
    path: String,
    identity: String,
    asset: Option<(String, i64, String)>,
}

#[cfg(windows)]
struct SerialMatch {
    reference: Reference,
    current: String,
    _held: std::fs::File,
}

#[cfg(windows)]
impl Catalog {
    async fn collect_serial_relinks(
        &self,
        hold_for_commit: bool,
    ) -> anyhow::Result<(SerialRelinkPreview, Vec<SerialMatch>)> {
        use sha2::{Digest, Sha256};
        use sqlx::Row;
        let assets = sqlx::query("SELECT id,path,identity,size,modified FROM assets WHERE missing=1 AND deleted_ms IS NULL AND purged=0 ORDER BY id")
            .fetch_all(&self.db).await?;
        let total = assets.len() as u32;
        let sources = sqlx::query("SELECT path,identity FROM sources ORDER BY path")
            .fetch_all(&self.db)
            .await?;
        let references = assets
            .into_iter()
            .filter_map(|row| {
                Some(Reference {
                    path: row.get("path"),
                    identity: row.get::<Option<String>, _>("identity")?,
                    asset: Some((row.get("id"), row.get("size"), row.get("modified"))),
                })
            })
            .chain(sources.into_iter().filter_map(|row| {
                Some(Reference {
                    path: row.get("path"),
                    identity: row.get::<Option<String>, _>("identity")?,
                    asset: None,
                })
            }))
            .collect::<Vec<_>>();
        let directory = self.directory.clone();
        tokio::task::spawn_blocking(move || {
            let volumes = crate::storage::local_drive_volumes()?;
            let mut preview = SerialRelinkPreview::default();
            let mut digest = Sha256::new();
            let mut matches = Vec::new();
            for reference in references {
                let path = std::path::Path::new(&reference.path);
                let Some((old_serial, _)) = reference.identity.split_once(':') else {
                    continue;
                };
                if path.starts_with(&directory)
                    || volumes.iter().any(|(_, serial)| serial == old_serial)
                {
                    continue;
                }
                let metadata = reference
                    .asset
                    .as_ref()
                    .map(|(_, size, modified)| (*size, modified.as_str()));
                let Some((current, held)) =
                    inspect_serial_change(path, &reference.identity, metadata)
                else {
                    continue;
                };
                if reference.asset.is_some() {
                    preview.files += 1;
                } else {
                    preview.sources += 1;
                }
                let entry = serde_json::to_vec(&(
                    &reference.path,
                    &reference.identity,
                    &reference.asset,
                    &current,
                ))?;
                digest.update((entry.len() as u64).to_le_bytes());
                digest.update(entry);
                if hold_for_commit {
                    matches.push(SerialMatch {
                        reference,
                        current,
                        _held: held,
                    });
                }
            }
            preview.remaining_files = total - preview.files;
            digest.update(total.to_le_bytes());
            preview.revision = format!("{:x}", digest.finalize());
            Ok((preview, matches))
        })
        .await?
    }
}

#[cfg(windows)]
pub(crate) fn inspect_serial_change(
    path: &std::path::Path,
    expected: &str,
    asset: Option<(i64, &str)>,
) -> Option<(String, std::fs::File)> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ,
    };
    crate::storage::drive_letter(path)?;
    if crate::storage::is_recycle_path(path) {
        return None;
    }
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    let meta = held.metadata().ok()?;
    let observed = crate::storage::identity_file(&held)?;
    if !serial_changed(expected, &observed)
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || path.canonicalize().ok()? != path
    {
        return None;
    }
    if let Some((size, modified)) = asset {
        if !meta.is_file()
            || i64::try_from(meta.len()).ok()? != size
            || format!("{:?}", meta.modified().ok()?) != modified
        {
            return None;
        }
    } else if !meta.is_dir() {
        return None;
    }
    Some((observed, held))
}

#[cfg(windows)]
fn serial_changed(expected: &str, observed: &str) -> bool {
    let Some((old_serial, old_file)) = expected.split_once(':') else {
        return false;
    };
    let Some((new_serial, new_file)) = observed.split_once(':') else {
        return false;
    };
    old_serial.len() == 8
        && old_serial.bytes().all(|b| b.is_ascii_hexdigit())
        && old_serial != new_serial
        && old_file == new_file
}

#[cfg(all(test, windows))]
mod tests {
    use crate::{storage, Catalog};
    use anyhow::Result;

    #[tokio::test]
    async fn confirmed_relink_updates_only_matching_files_and_sources() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("source");
        std::fs::create_dir(&root)?;
        let root = root.canonicalize()?;
        let cat = Catalog::open(&dir.path().join("library")).await?;
        cat.register_source(&root).await?;
        for name in ["original.png", "absent.png", "edited.png"] {
            let file = root.join(name);
            image::RgbaImage::new(3, 5).save(&file)?;
            cat.index(file, false).await?;
        }
        let original = root.join("original.png");
        let current = storage::identity(&original).unwrap();
        let serials = storage::local_drive_volumes()?;
        let old = (1u32..)
            .map(|n| format!("{n:08x}"))
            .find(|old| !serials.iter().any(|(_, serial)| serial == old))
            .unwrap();
        sqlx::query("UPDATE assets SET identity=? || substr(identity,9),tags='元のタグ'")
            .bind(&old)
            .execute(&cat.db)
            .await?;
        sqlx::query("UPDATE sources SET identity=? || substr(identity,9)")
            .bind(&old)
            .execute(&cat.db)
            .await?;
        std::fs::remove_file(root.join("absent.png"))?;
        std::fs::write(root.join("edited.png"), b"different contents")?;
        let report = cat
            .recover_file_locations(&std::sync::atomic::AtomicBool::new(false))
            .await?;
        assert_eq!(report.pending_serial_relinks, [original.clone()]);
        assert!(cat.serial_relink_available());
        assert!(cat.active_source_paths().await?.is_empty());

        let preview = cat.serial_relink_preview().await?;
        assert_eq!(
            (preview.files, preview.sources, preview.remaining_files),
            (1, 1, 2)
        );
        assert!(cat.apply_serial_relinks("stale").await.is_err());
        let before: String =
            sqlx::query_scalar("SELECT identity FROM assets WHERE name='original.png'")
                .fetch_one(&cat.db)
                .await?;
        assert!(before.starts_with(&old));
        // An item changed after preview invalidates the entire confirmation.
        let renamed = root.join("renamed.png");
        std::fs::rename(&original, &renamed)?;
        assert!(cat.apply_serial_relinks(&preview.revision).await.is_err());
        assert!(cat.active_source_paths().await?.is_empty());
        std::fs::rename(&renamed, &original)?;

        cat.apply_serial_relinks(&preview.revision).await?;
        assert!(!cat.serial_relink_available());
        assert_eq!(cat.active_source_paths().await?, [root]);
        let (identity, tags, missing): (String, String, bool) =
            sqlx::query_as("SELECT identity,tags,missing FROM assets WHERE name='original.png'")
                .fetch_one(&cat.db)
                .await?;
        assert_eq!(identity, current);
        assert_eq!(tags, "元のタグ");
        assert!(!missing);
        assert_eq!(cat.serial_relink_preview().await?.remaining_files, 2);
        assert!(cat.apply_serial_relinks(&preview.revision).await.is_err());
        Ok(())
    }
}
