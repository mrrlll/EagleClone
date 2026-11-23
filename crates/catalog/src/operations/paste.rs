use super::{
    external_move::{ensure_target_absent, move_path_snapshot},
    *,
};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, ffi::OsStr};

fn ordinary(path: &Path) -> Result<std::fs::Metadata> {
    let meta = std::fs::symlink_metadata(path)?;
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let linked = meta.file_type().is_symlink();
    ensure!(
        !linked && (meta.is_file() || meta.is_dir()),
        "リンクや特殊なファイルを含むフォルダはコピーできません"
    );
    Ok(meta)
}

pub(super) fn signature(root: &Path) -> Result<String> {
    let mut result = Sha256::new();
    for entry in walkdir::WalkDir::new(root)
        .follow_root_links(false)
        .sort_by_file_name()
    {
        let entry = entry?;
        let meta = ordinary(entry.path())?;
        let name = entry.path().strip_prefix(root)?.to_string_lossy();
        result.update((name.len() as u64).to_le_bytes());
        result.update(name.as_bytes());
        result.update([u8::from(meta.is_dir())]);
        if meta.is_file() {
            result.update(digest(entry.path())?.as_bytes());
        }
    }
    Ok(format!("{:x}", result.finalize()))
}

fn copy_tree(source: &Path, target: &Path) -> Result<String> {
    let original = signature(source)?;
    for entry in walkdir::WalkDir::new(source).follow_root_links(false) {
        let entry = entry?;
        let meta = ordinary(entry.path())?;
        let relative = entry.path().strip_prefix(source)?;
        let output = if relative.as_os_str().is_empty() {
            target.to_owned()
        } else {
            target.join(relative)
        };
        if meta.is_dir() {
            std::fs::create_dir(&output)?;
        } else {
            let mut input = std::fs::File::open(entry.path())?;
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&output)?;
            std::io::copy(&mut input, &mut file)?;
            file.set_times(std::fs::FileTimes::new().set_modified(meta.modified()?))?;
            file.sync_all()?;
        }
    }
    ensure!(
        signature(source)? == original && signature(target)? == original,
        "コピー中に内容が変わりました。操作内容を作り直してください"
    );
    Ok(original)
}

fn owned_stage(path: &Path, expected: Option<&str>) -> bool {
    crate::sources::plain_directory(path)
        && storage::identity(path)
            .as_deref()
            .is_some_and(|id| Some(id) == expected)
}

impl Catalog {
    pub(super) async fn cancel_paste_staging(&self, id: &str) -> Result<()> {
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT payload FROM operation_items WHERE operation_id=?")
                .bind(id)
                .fetch_all(&self.db)
                .await?;
        for payload in rows {
            let item: JournalItem = serde_json::from_str(&payload)?;
            if let Some(stage) = item.staging {
                let path = Path::new(&stage);
                if owned_stage(path, item.staging_identity.as_deref()) {
                    std::fs::remove_dir_all(path)?;
                }
            }
        }
        Ok(())
    }

    pub(super) async fn paste_target(
        &self,
        source: &Path,
        parent: &Path,
        directory: bool,
        reserved: &HashSet<String>,
    ) -> Result<PathBuf> {
        let base = source
            .file_name()
            .and_then(OsStr::to_str)
            .context("ファイル名がありません")?;
        let (stem, extension) = if directory {
            (base, String::new())
        } else {
            let extension = source
                .extension()
                .map(|ext| format!(".{}", ext.to_string_lossy()))
                .unwrap_or_default();
            (&base[..base.len() - extension.len()], extension)
        };
        let stem = if source.parent() == Some(parent) {
            format!("{stem} - コピー")
        } else {
            stem.to_owned()
        };
        for number in 1..=200_001 {
            let suffix = if number == 1 {
                String::new()
            } else {
                format!(" ({number})")
            };
            let tail = format!("{suffix}{extension}");
            let mut units = tail.encode_utf16().count();
            let prefix: String = stem
                .chars()
                .take_while(|c| {
                    units += c.len_utf16();
                    units <= 255
                })
                .collect();
            let candidate = parent.join(format!("{prefix}{tail}"));
            let key = candidate.to_string_lossy();
            if reserved.contains(&key.to_lowercase()) {
                continue;
            }
            match std::fs::symlink_metadata(&candidate) {
                Ok(_) => continue,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            let registered: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE path=? COLLATE NOCASE)",
            )
            .bind(key.as_ref())
            .fetch_one(&self.db)
            .await?;
            if !registered {
                return Ok(candidate);
            }
        }
        anyhow::bail!("貼り付け先に空いている名前がありません")
    }

    pub(super) async fn execute_copy_path(
        &self,
        id: &str,
        ordinal: i64,
        item: &mut JournalItem,
        external: ExternalMove,
    ) -> Result<()> {
        let source = PathBuf::from(&item.public.source);
        let target = PathBuf::from(
            item.public
                .target
                .as_ref()
                .context("コピー先がありません")?,
        );
        let parent = target.parent().context("コピー先がありません")?;
        let _directory = storage::hold_location(parent)?;
        ensure!(
            self.validated_folder(parent.to_string_lossy().into_owned())
                .await?
                == parent
                && storage::identity(parent) == external.destination_identity,
            "コピー先フォルダが変更されています"
        );
        let stage = parent.join(format!(".eagleclone-paste-{id}-{ordinal}.partial"));
        let prepared = stage.join("item");
        let expected_identity = item
            .target_snapshot
            .as_ref()
            .and_then(|s| s.identity.as_deref());
        let published = expected_identity.is_some()
            && storage::identity(&target).as_deref() == expected_identity;
        if !published {
            ensure_target_absent(&target)?;
            let ready = expected_identity.is_some()
                && storage::identity(&prepared).as_deref() == expected_identity
                && owned_stage(&stage, item.staging_identity.as_deref());
            if ready {
                let path = prepared.clone();
                let actual = tokio::task::spawn_blocking(move || signature(&path)).await??;
                ensure!(
                    item.external
                        .as_ref()
                        .and_then(|entry| entry.result_signature.as_ref())
                        == Some(&actual),
                    "一時コピーが変更されています"
                );
            }
            if !ready {
                if stage.try_exists()? {
                    ensure!(
                        owned_stage(&stage, item.staging_identity.as_deref()),
                        "一時コピーの所有を確認できません"
                    );
                    std::fs::remove_dir_all(&stage)?;
                }
                std::fs::create_dir(&stage)?;
                item.staging = Some(stage.to_string_lossy().into_owned());
                item.staging_identity = storage::identity(&stage);
                self.save_item(id, ordinal, item).await?;
                let expected = item
                    .source_snapshot
                    .clone()
                    .context("コピー元の情報がありません")?;
                let input = source.clone();
                let output = prepared.clone();
                let value = tokio::task::spawn_blocking(move || {
                    ensure!(
                        move_path_snapshot(&input, external.directory)? == expected,
                        "コピー元が変更されています"
                    );
                    copy_tree(&input, &output)
                })
                .await??;
                item.target_snapshot = Some(path_fingerprint(&prepared, external.directory)?);
                item.external.as_mut().unwrap().result_signature = Some(value);
                item.public.state = OperationState::Prepared;
                self.save_item(id, ordinal, item).await?;
            }
            let input = prepared.clone();
            let output = target.clone();
            tokio::task::spawn_blocking(move || move_no_replace(&input, &output)).await??;
        }
        if owned_stage(&stage, item.staging_identity.as_deref()) {
            let _ = std::fs::remove_dir(&stage);
        }
        item.public.state = OperationState::Completed;
        item.public.message = None;
        self.save_item(id, ordinal, item).await
    }

    pub async fn undo_paste(&self, id: &str) -> Result<Vec<String>> {
        let undo_id = format!("undo-{id}");
        let paths = self.move_change_paths(id).await?;
        {
            let _guard = self.mutation_gate.write().await;
            let plan = self.operation(id).await?;
            if plan.state == OperationState::Cancelled {
                return Ok(paths);
            }
            ensure!(
                plan.state == OperationState::Completed,
                "貼り付けが完了していません"
            );
            if self.operation(&undo_id).await.is_err() {
                let rows: Vec<String> = sqlx::query_scalar(
                    "SELECT payload FROM operation_items WHERE operation_id=? ORDER BY ordinal",
                )
                .bind(id)
                .fetch_all(&self.db)
                .await?;
                let mut undo = Vec::new();
                let mut copies = Vec::new();
                for (ordinal, payload) in rows.into_iter().enumerate() {
                    let mut entry: JournalItem = serde_json::from_str(&payload)?;
                    let metadata = entry
                        .external
                        .as_mut()
                        .filter(|e| e.paste && !e.undo)
                        .context("貼り付けを元に戻せません")?;
                    if entry.public.state == OperationState::Cancelled {
                        continue;
                    }
                    let from = PathBuf::from(
                        entry
                            .public
                            .target
                            .as_ref()
                            .context("貼り付け先がありません")?,
                    );
                    if plan.kind == "copy"
                        && metadata.copy_undo_assets.is_some()
                        && !from.try_exists()?
                    {
                        copies.push((ordinal as i64, from, entry, false));
                        continue;
                    }
                    let current = from.clone();
                    let expected = metadata
                        .result_signature
                        .clone()
                        .context("貼り付けた内容を確認できません")?;
                    let actual = tokio::task::spawn_blocking(move || signature(&current)).await??;
                    ensure!(actual == expected, "貼り付け後に内容が変わっています");
                    if plan.kind == "copy" {
                        ensure!(
                            entry
                                .target_snapshot
                                .as_ref()
                                .and_then(|item| item.identity.as_deref())
                                == storage::identity(&from).as_deref(),
                            "貼り付けたファイルが変更されています"
                        );
                        metadata.copy_undo_assets =
                            Some(self.copied_assets(&from, metadata.directory).await?);
                        copies.push((ordinal as i64, from, entry, true));
                        continue;
                    }
                    let to = PathBuf::from(&entry.public.source);
                    ensure_target_absent(&to)?;
                    ensure!(
                        to.parent().and_then(storage::identity)
                            == metadata.original_parent_identity,
                        "元のフォルダが変更されています"
                    );
                    metadata.destination_identity = metadata.original_parent_identity.clone();
                    metadata.undo = true;
                    entry.public.source = from.to_string_lossy().into_owned();
                    entry.public.target = Some(to.to_string_lossy().into_owned());
                    entry.public.state = OperationState::Planned;
                    entry.source_snapshot = Some(move_path_snapshot(&from, metadata.directory)?);
                    entry.target_snapshot = None;
                    entry.copied_hash = None;
                    entry.staging = None;
                    entry.staging_identity = None;
                    undo.push(entry);
                }
                if plan.kind == "copy" {
                    for (ordinal, target, entry, recycle) in copies {
                        if recycle {
                            self.save_item(id, ordinal, &entry).await?;
                            tokio::task::spawn_blocking(move || trash::delete(target)).await??;
                        }
                        self.finish_copy_undo(id, ordinal, entry).await?;
                    }
                    self.operation_state(id, OperationState::Cancelled).await?;
                    return Ok(paths);
                }
                self.store_operation_as(&undo_id, "move", undo).await?;
            }
        }
        let result = self.execute_operation(&undo_id).await?;
        ensure!(
            result.state == OperationState::Completed,
            "{}",
            result
                .items
                .iter()
                .find_map(|item| item.message.as_deref())
                .unwrap_or("貼り付けを元に戻せませんでした")
        );
        self.operation_state(id, OperationState::Cancelled).await?;
        Ok(paths)
    }

    async fn copied_assets(&self, path: &Path, directory: bool) -> Result<Vec<(String, String)>> {
        let mut query = sqlx::QueryBuilder::new(
            "SELECT id,path,identity FROM assets WHERE deleted_ms IS NULL AND purged=0 AND ",
        );
        if directory {
            crate::recovery::ReferenceScope::new([path.to_path_buf()]).sql(&mut query);
        } else {
            query
                .push("path=")
                .push_bind(path.to_string_lossy().into_owned());
        }
        let rows: Vec<(String, String, Option<String>)> =
            query.build_query_as().fetch_all(&self.db).await?;
        Ok(rows
            .into_iter()
            .filter(|(_, path, identity)| {
                identity.is_some() && *identity == storage::identity(Path::new(path))
            })
            .map(|(id, path, _)| (id, path))
            .collect())
    }

    async fn finish_copy_undo(&self, id: &str, ordinal: i64, mut entry: JournalItem) -> Result<()> {
        let mut tx = self.db.begin().await?;
        let mut thumbnails = Vec::<String>::new();
        let assets = entry
            .external
            .as_mut()
            .and_then(|data| data.copy_undo_assets.take());
        for (asset, path) in assets.into_iter().flatten() {
            let deleted = sqlx::query("DELETE FROM assets WHERE id=? AND path=?")
                .bind(&asset)
                .bind(path)
                .execute(&mut *tx)
                .await?;
            if deleted.rows_affected() > 0 {
                thumbnails.extend(
                    sqlx::query_scalar::<_, String>(
                        "DELETE FROM cache_files WHERE asset_id=? RETURNING path",
                    )
                    .bind(asset)
                    .fetch_all(&mut *tx)
                    .await?,
                );
            }
        }
        entry.public.state = OperationState::Cancelled;
        sqlx::query("UPDATE operation_items SET payload=? WHERE operation_id=? AND ordinal=?")
            .bind(serde_json::to_string(&entry)?)
            .bind(id)
            .bind(ordinal)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        for thumbnail in thumbnails {
            let _ = tokio::fs::remove_file(thumbnail).await;
        }
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn copy_refuses_a_target_created_after_planning() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("source");
        std::fs::create_dir(&root)?;
        let original = root.join("file.txt");
        std::fs::write(&original, b"original")?;
        let catalog = Catalog::open(&temp.path().join("library")).await?;
        catalog.register_source(&root).await?;
        let plan = catalog
            .plan_operation(OperationRequest::PastePaths {
                paths: vec![original.to_string_lossy().into_owned()],
                directory: root.to_string_lossy().into_owned(),
                cut: false,
            })
            .await?;
        let target = root.join("file - コピー.txt");
        std::fs::write(&target, b"collision")?;
        assert_eq!(
            catalog.execute_operation(&plan.id).await?.state,
            OperationState::NeedsReview
        );
        assert_eq!(std::fs::read(&target)?, b"collision");
        std::fs::remove_file(&target)?;
        assert_eq!(
            catalog.execute_operation(&plan.id).await?.state,
            OperationState::Completed
        );
        assert_eq!(std::fs::read(&original)?, b"original");
        assert_eq!(std::fs::read(&target)?, b"original");
        Ok(())
    }
}
