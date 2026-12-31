//! Planning an operation: what would change, checked before anything moves.
use super::*;

impl Catalog {
    pub async fn plan_operation(&self, request: OperationRequest) -> Result<OperationPlan> {
        let _guard = self.mutation_gate.read().await;
        let request = match request {
            OperationRequest::MovePaths { paths, directory } => {
                return self.plan_transfer(paths, directory, false, true).await
            }
            OperationRequest::PastePaths {
                paths,
                directory,
                cut,
            } => return self.plan_transfer(paths, directory, true, cut).await,
            other => other,
        };
        let (kind, ids, destination, filename) = match &request {
            OperationRequest::MovePaths { .. } | OperationRequest::PastePaths { .. } => {
                unreachable!()
            }
            OperationRequest::MoveSelection {
                selection,
                directory,
            } => (
                "move",
                self.resolve_selection(selection).await?,
                Some(PathBuf::from(directory).canonicalize()?),
                None,
            ),
            OperationRequest::TrashSelection { selection } => (
                "trash",
                self.resolve_selection(selection).await?,
                None,
                None,
            ),
            OperationRequest::Rename { asset_id, filename } => {
                crate::naming::validate_filename(filename)?;
                (
                    "rename",
                    vec![asset_id.clone()],
                    None,
                    Some(filename.clone()),
                )
            }
            OperationRequest::Move {
                asset_ids,
                directory,
            } => (
                "move",
                asset_ids.clone(),
                Some(PathBuf::from(directory).canonicalize()?),
                None,
            ),
            OperationRequest::Trash { asset_ids } => ("trash", asset_ids.clone(), None, None),
            OperationRequest::Relink { asset_id, path } => (
                "relink",
                vec![asset_id.clone()],
                Some(PathBuf::from(path).canonicalize()?),
                None,
            ),
        };
        ensure!(!ids.is_empty(), "画像を選択してください");
        if kind == "move" {
            ensure!(
                destination.as_ref().unwrap().is_dir(),
                "移動先フォルダがありません"
            );
        }
        let mut seen = std::collections::HashSet::new();
        let mut targets = std::collections::HashSet::new();
        let mut planned = vec![];
        for id in ids {
            if !seen.insert(id.clone()) {
                continue;
            }
            let asset = self.asset(&id).await?;
            let source = if kind == "relink" {
                PathBuf::from(&asset.path)
            } else {
                self.validated_source(&id).await?
            };
            let target = match kind {
                "rename" => Some(
                    source
                        .parent()
                        .context("親フォルダがありません")?
                        .join(filename.as_ref().unwrap()),
                ),
                "move" => Some(
                    destination
                        .as_ref()
                        .unwrap()
                        .join(source.file_name().context("ファイル名がありません")?),
                ),
                "relink" => destination.clone(),
                _ => None,
            };
            let target = target.map(|p| p.to_string_lossy().to_string());
            let source_path = source.clone();
            let snapshot = if kind == "relink" {
                ensure!(
                    original_file_absent(&source)?,
                    "リンク先の変更はリンク切れの画像に対して行ってください"
                );
                None
            } else {
                Some(tokio::task::spawn_blocking(move || fingerprint(&source_path)).await??)
            };
            let mut target_snapshot = None;
            let mut merge_target = None;
            if let Some(raw) = &target {
                let target = PathBuf::from(raw);
                ensure!(
                    !target.starts_with(&self.directory) && !storage::is_recycle_path(&target),
                    "アプリの管理フォルダやごみ箱は指定できません"
                );
                ensure!(
                    targets.insert(raw.to_lowercase()),
                    "同じ移動先に複数のファイルが重なります"
                );
                if kind == "relink" {
                    ensure!(
                        crate::jobs::supported(&target),
                        "対応している画像ファイルを指定してください"
                    );
                    let input = target.clone();
                    target_snapshot =
                        Some(tokio::task::spawn_blocking(move || fingerprint(&input)).await??);
                    if let Some(row) = sqlx::query("SELECT * FROM assets WHERE path=? AND id<>?")
                        .bind(raw)
                        .bind(&id)
                        .fetch_optional(&self.db)
                        .await?
                    {
                        merge_target = Some(asset_from_row(&row));
                    }
                } else {
                    ensure!(&source != &target, "元の場所と移動先が同じです");
                    ensure!(
                        source
                            .extension()
                            .and_then(|s| s.to_str())
                            .map(str::to_lowercase)
                            == target
                                .extension()
                                .and_then(|s| s.to_str())
                                .map(str::to_lowercase),
                        "拡張子は変更できません"
                    );
                    let case_only = asset.path.eq_ignore_ascii_case(raw);
                    ensure!(
                        !target.try_exists()? || case_only,
                        crate::error::AppError::new(
                            crate::error::ErrorCode::AlreadyExists,
                            "移動先に同名のファイルがあります"
                        )
                    );
                    let occupied: i64 =
                        sqlx::query_scalar("SELECT count(*) FROM assets WHERE path=? AND id<>?")
                            .bind(raw)
                            .bind(&id)
                            .fetch_one(&self.db)
                            .await?;
                    ensure!(occupied == 0, "移動先は別の画像として登録済みです");
                }
            }
            planned.push(JournalItem {
                public: OperationItem {
                    asset_id: id,
                    source: asset.path,
                    target,
                    state: OperationState::Planned,
                    message: merge_target
                        .as_ref()
                        .map(|_| "登録済みの再リンク先のタグ・メモ・フォルダを統合します".into()),
                },
                source_snapshot: snapshot,
                target_snapshot,
                copied_hash: None,
                verified_source_removed: false,
                staging: None,
                staging_identity: None,
                trash_confirmed: false,
                merge_target,
                external: None,
            });
        }
        self.store_operation(kind, planned).await
    }
}
