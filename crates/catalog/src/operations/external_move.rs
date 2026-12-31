use super::*;
use std::collections::HashSet;

pub(super) fn move_path_snapshot(path: &Path, directory: bool) -> Result<Fingerprint> {
    ensure!(path.canonicalize()? == path, "元の場所が変更されています");
    let snapshot = path_fingerprint(path, directory)?;
    if directory {
        std::fs::read_dir(path)?;
    } else {
        std::fs::File::open(path)?;
    }
    #[cfg(windows)]
    ensure!(
        snapshot.identity.is_some(),
        "移動元の File ID を確認できません"
    );
    Ok(snapshot)
}

pub(super) fn ensure_target_absent(target: &Path) -> Result<()> {
    match std::fs::symlink_metadata(target) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
        Ok(_) => Err(crate::error::AppError::new(
            crate::error::ErrorCode::AlreadyExists,
            "移動先に同名のファイルまたはフォルダがあります",
        )
        .into()),
    }
}

impl Catalog {
    pub(super) async fn plan_transfer(
        &self,
        paths: Vec<String>,
        directory: String,
        paste: bool,
        cut: bool,
    ) -> Result<OperationPlan> {
        ensure!(
            !paths.is_empty(),
            "移動するファイルまたはフォルダがありません"
        );
        let destination = self.validated_folder(directory).await?;
        ensure!(
            !storage::is_recycle_path(&destination),
            "ごみ箱内には移動できません"
        );
        let destination_identity = storage::identity(&destination);
        #[cfg(windows)]
        ensure!(
            destination_identity.is_some(),
            "移動先の File ID を確認できません"
        );
        let mut sources = HashSet::new();
        let mut targets = HashSet::new();
        let mut planned = vec![];
        for raw in paths {
            let input = Path::new(&raw);
            let meta = std::fs::symlink_metadata(input)
                .with_context(|| format!("移動元を読み込めません: {raw}"))?;
            let directory = meta.is_dir();
            #[cfg(windows)]
            let linked = {
                use std::os::windows::fs::MetadataExt;
                meta.file_attributes() & 0x400 != 0
            };
            #[cfg(not(windows))]
            let linked = meta.file_type().is_symlink();
            ensure!(!linked, "リンクされたファイルやフォルダは移動できません");
            let source = input.canonicalize()?;
            ensure!(
                !source.starts_with(&self.directory)
                    && !(directory && self.directory.starts_with(&source))
                    && !storage::is_recycle_path(&source),
                "アプリの管理フォルダやごみ箱は指定できません"
            );
            if !sources.insert(source.clone()) {
                continue;
            }
            ensure!(
                !destination.starts_with(&source),
                "フォルダを自身の中に移動できません"
            );
            let target = if paste {
                if cut && source.parent() == Some(destination.as_path()) {
                    continue;
                }
                self.paste_target(&source, &destination, directory, &targets)
                    .await?
            } else {
                destination.join(source.file_name().context("ファイル名がありません")?)
            };
            ensure!(source != target, "元の場所と移動先が同じです");
            let target_text = target.to_string_lossy().into_owned();
            ensure!(
                targets.insert(target_text.to_lowercase()),
                "同じ移動先に複数のファイルやフォルダが重なります"
            );
            ensure_target_absent(&target)?;
            let source_path = source.clone();
            let (snapshot, result_signature) = tokio::task::spawn_blocking(move || {
                let snapshot = move_path_snapshot(&source_path, directory)?;
                let signature = (paste && cut)
                    .then(|| super::paste::signature(&source_path))
                    .transpose()?;
                Ok::<_, anyhow::Error>((snapshot, signature))
            })
            .await??;
            let source_text = source.to_string_lossy().into_owned();
            let asset = if directory {
                None
            } else {
                sqlx::query("SELECT id,identity FROM assets WHERE path=? AND missing=0 AND deleted_ms IS NULL AND purged=0")
                    .bind(&source_text)
                    .fetch_optional(&self.db)
                    .await?
            };
            let catalogued = asset.is_some();
            let asset_id = if let Some(row) = asset {
                let identity: Option<String> = row.get("identity");
                ensure!(
                    identity.is_none() || identity == snapshot.identity,
                    "登録した画像と File ID が異なります。再走査してください"
                );
                row.get("id")
            } else {
                uuid::Uuid::new_v4().to_string()
            };
            planned.push(JournalItem {
                public: OperationItem {
                    asset_id,
                    source: source_text,
                    target: Some(target_text),
                    state: OperationState::Planned,
                    message: None,
                },
                source_snapshot: Some(snapshot),
                target_snapshot: None,
                copied_hash: None,
                verified_source_removed: false,
                staging: None,
                staging_identity: None,
                trash_confirmed: false,
                merge_target: None,
                external: Some(ExternalMove {
                    directory,
                    catalogued,
                    destination_identity: destination_identity.clone(),
                    paste,
                    original_parent_identity: if paste && cut {
                        source.parent().and_then(storage::identity)
                    } else {
                        None
                    },
                    undo: false,
                    result_signature,
                    copy_undo_assets: None,
                }),
            });
        }
        ensure!(
            sources.iter().all(|source| !source
                .ancestors()
                .skip(1)
                .any(|parent| sources.contains(parent))),
            "同じフォルダとその中身を一緒に移動できません"
        );
        ensure!(!planned.is_empty(), "元の場所と移動先が同じです");
        self.store_operation(if cut { "move" } else { "copy" }, planned)
            .await
    }

    pub(super) async fn execute_move_path(
        &self,
        id: &str,
        ordinal: i64,
        item: &mut JournalItem,
        external: ExternalMove,
    ) -> Result<()> {
        let source = PathBuf::from(&item.public.source);
        let target = PathBuf::from(item.public.target.as_ref().context("移動先がありません")?);
        let parent = target.parent().context("移動先がありません")?;
        let _destination = storage::hold_location(parent)?;
        ensure!(
            (if external.undo {
                parent.canonicalize()? == parent && crate::sources::plain_directory(parent)
            } else {
                self.validated_folder(parent.to_string_lossy().into_owned())
                    .await?
                    == parent
            }) && storage::identity(parent) == external.destination_identity,
            "移動先フォルダが変更されています"
        );
        let expected = item
            .source_snapshot
            .clone()
            .context("操作前の情報がありません")?;
        let already_moved =
            !source.try_exists()? && target.try_exists()? && owns_destination(item, &target);
        if external.catalogued {
            let current = self.asset(&item.public.asset_id).await?;
            ensure!(
                current.path == item.public.source
                    || (already_moved && Path::new(&current.path) == target),
                "登録情報の場所が変更されています。操作内容を作り直してください"
            );
        }
        if !already_moved {
            let original = source.clone();
            let snapshot = expected.clone();
            tokio::task::spawn_blocking(move || {
                ensure!(
                    move_path_snapshot(&original, external.directory)? == snapshot,
                    "確認後に移動元が変更されました。操作内容を作り直してください"
                );
                if external.paste {
                    let actual = super::paste::signature(&original)?;
                    ensure!(
                        Some(&actual) == external.result_signature.as_ref(),
                        "移動後に内容が変わっています"
                    );
                }
                Ok::<_, anyhow::Error>(())
            })
            .await??;
            if item.copied_hash.is_some() && target.try_exists()? {
                self.finish_verified_copy(id, ordinal, item, &source, &target, &expected)
                    .await?;
            } else {
                ensure_target_absent(&target)?;
                let occupied: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM assets WHERE path=? AND id<>?)",
                )
                .bind(target.to_string_lossy().as_ref())
                .bind(&item.public.asset_id)
                .fetch_one(&self.db)
                .await?;
                ensure!(!occupied, "移動先は別の画像として登録されています");
                item.public.state = OperationState::Executing;
                self.save_item(id, ordinal, item).await?;
                let from = source.clone();
                let to = target.clone();
                let moved =
                    tokio::task::spawn_blocking(move || move_no_replace(&from, &to)).await?;
                if let Err(error) = moved {
                    if !same_volume_error(&error) {
                        return Err(error.into());
                    }
                    ensure!(
                        !external.directory,
                        "別ドライブへのフォルダ移動には対応していません"
                    );
                    self.copy_across_volume(id, ordinal, item, &source, &target, &expected)
                        .await?;
                }
            }
            item.public.state = OperationState::Moved;
            self.save_item(id, ordinal, item).await?;
        }
        if external.catalogued {
            self.set_asset_path_after_move(item, &target).await?;
        }
        item.public.state = OperationState::Completed;
        item.public.message = None;
        self.save_item(id, ordinal, item).await
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn drop_plan_never_replaces_a_file_created_after_confirmation() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("root");
        std::fs::create_dir(&root)?;
        let source = temp.path().join("item.bin");
        std::fs::write(&source, b"source")?;
        let cat = Catalog::open(&temp.path().join("library")).await?;
        cat.register_source(&root).await?;
        let plan = cat
            .plan_operation(OperationRequest::MovePaths {
                paths: vec![source.to_string_lossy().into_owned()],
                directory: root.to_string_lossy().into_owned(),
            })
            .await?;
        let target = root.join("item.bin");
        std::fs::write(&target, b"destination")?;
        let result = cat.execute_operation(&plan.id).await?;
        assert_eq!(result.state, OperationState::NeedsReview);
        assert_eq!(std::fs::read(&source)?, b"source");
        assert_eq!(std::fs::read(&target)?, b"destination");
        std::fs::remove_file(&target)?;
        assert_eq!(
            cat.execute_operation(&plan.id).await?.state,
            OperationState::Completed
        );
        assert!(!source.exists());
        assert_eq!(std::fs::read(&target)?, b"source");
        Ok(())
    }

    #[tokio::test]
    async fn drop_plan_rejects_replaced_destination_directory() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("root");
        let folder = root.join("target");
        std::fs::create_dir_all(&folder)?;
        let source = temp.path().join("item.bin");
        std::fs::write(&source, b"source")?;
        let cat = Catalog::open(&temp.path().join("library")).await?;
        cat.register_source(&root).await?;
        let plan = cat
            .plan_operation(OperationRequest::MovePaths {
                paths: vec![source.to_string_lossy().into_owned()],
                directory: folder.to_string_lossy().into_owned(),
            })
            .await?;
        std::fs::rename(&folder, root.join("old target"))?;
        std::fs::create_dir(&folder)?;
        assert_eq!(
            cat.execute_operation(&plan.id).await?.state,
            OperationState::NeedsReview
        );
        assert!(source.is_file());
        assert!(!folder.join("item.bin").exists());
        Ok(())
    }
}
