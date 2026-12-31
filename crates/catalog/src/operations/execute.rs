//! Carrying out a planned operation on the original files.
use super::*;

impl Catalog {
    pub async fn execute_operation(&self, id: &str) -> Result<OperationPlan> {
        let _guard = self.mutation_gate.write().await;
        let plan = self.operation(id).await?;
        if plan.state == OperationState::Completed {
            return Ok(plan);
        }
        ensure!(
            plan.state != OperationState::Cancelled,
            crate::error::AppError::new(
                crate::error::ErrorCode::Cancelled,
                "キャンセルされた操作です"
            )
        );
        self.operation_state(id, OperationState::Executing).await?;
        let rows = sqlx::query(
            "SELECT ordinal,payload FROM operation_items WHERE operation_id=? ORDER BY ordinal",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        for row in rows {
            let ordinal: i64 = row.get("ordinal");
            let mut item: JournalItem = serde_json::from_str(&row.get::<String, _>("payload"))?;
            if item.public.state == OperationState::Completed {
                continue;
            }
            let result = self.execute_item(id, ordinal, &plan.kind, &mut item).await;
            if result.is_ok()
                && plan.kind == "move"
                && item.external.as_ref().is_none_or(|entry| entry.catalogued)
            {
                self.moved_out_of_inbox(&item.public.asset_id).await?;
            }
            if let Err(error) = result {
                item.public.state = OperationState::NeedsReview;
                item.public.message = Some(format!("{error:#}"));
                self.save_item(id, ordinal, &item).await?;
                self.operation_state(id, OperationState::NeedsReview)
                    .await?;
                return self.operation(id).await;
            }
        }
        self.operation_state(id, OperationState::Completed).await?;
        self.operation(id).await
    }
    pub(super) async fn execute_item(
        &self,
        id: &str,
        ordinal: i64,
        kind: &str,
        item: &mut JournalItem,
    ) -> Result<()> {
        if let Some(external) = item.external.clone() {
            if kind == "copy" {
                return self.execute_copy_path(id, ordinal, item, external).await;
            }
            return self.execute_move_path(id, ordinal, item, external).await;
        }
        let source = PathBuf::from(&item.public.source);
        let target = item.public.target.as_ref().map(PathBuf::from);
        let current = self.asset(&item.public.asset_id).await?;
        if target.as_ref().is_some_and(|p| {
            current.path == p.to_string_lossy()
                && p.exists()
                && (kind == "relink" || owns_destination(item, p))
        }) {
            item.public.state = OperationState::Completed;
            item.public.message = None;
            self.save_item(id, ordinal, item).await?;
            return Ok(());
        }
        ensure!(
            current.path == item.public.source,
            "登録情報の場所が変更されています。操作内容を作り直してください"
        );
        if kind == "relink" {
            if self.asset(&item.public.asset_id).await?.path
                == item.public.target.as_ref().unwrap().as_str()
            {
                item.public.state = OperationState::Completed;
                item.public.message = None;
                self.save_item(id, ordinal, item).await?;
                return Ok(());
            }
            ensure!(
                original_file_absent(&source)?,
                "元の場所にファイルが復帰しています。再走査してください"
            );
            let path = target.as_ref().unwrap().clone();
            let expected = item.target_snapshot.clone().unwrap();
            tokio::task::spawn_blocking(move || unchanged(&path, &expected)).await??;
            self.apply_relink(item).await?;
        } else {
            let expected = item
                .source_snapshot
                .clone()
                .context("操作前の情報がありません")?;
            // An interrupted same-volume move can be identified without deleting any files.
            if let Some(target) = &target {
                let moved =
                    !source.try_exists()? && target.try_exists()? && owns_destination(item, target);
                let case_only = kind == "rename"
                    && source != *target
                    && source
                        .to_string_lossy()
                        .eq_ignore_ascii_case(&target.to_string_lossy());
                if moved || (case_only && rename_reached_target(item, target)?) {
                    self.set_asset_path_after_move(item, target).await?;
                    item.public.state = OperationState::Completed;
                    item.public.message = None;
                    self.save_item(id, ordinal, item).await?;
                    return Ok(());
                }
            }
            if kind == "trash" && item.trash_confirmed && !source.try_exists()? {
                sqlx::query("UPDATE assets SET missing=1 WHERE id=?")
                    .bind(&item.public.asset_id)
                    .execute(&self.db)
                    .await?;
            } else {
                let path = source.clone();
                let snapshot = expected.clone();
                tokio::task::spawn_blocking(move || unchanged(&path, &snapshot)).await??;
                if kind == "trash" {
                    item.public.state = OperationState::Executing;
                    self.save_item(id, ordinal, item).await?;
                    let path = source.clone();
                    tokio::task::spawn_blocking(move || trash::delete(path)).await??;
                    ensure!(
                        !source.try_exists()?,
                        "ごみ箱への移動を完了できませんでした"
                    );
                    item.public.state = OperationState::Trashed;
                    item.trash_confirmed = true;
                    self.save_item(id, ordinal, item).await?;
                    sqlx::query("UPDATE assets SET missing=1 WHERE id=?")
                        .bind(&item.public.asset_id)
                        .execute(&self.db)
                        .await?;
                } else {
                    let target = target.as_ref().context("移動先がありません")?;
                    let occupied: i64 =
                        sqlx::query_scalar("SELECT count(*) FROM assets WHERE path=? AND id<>?")
                            .bind(target.to_string_lossy().as_ref())
                            .bind(&item.public.asset_id)
                            .fetch_one(&self.db)
                            .await?;
                    ensure!(
                        occupied == 0,
                        "移動先は別の画像として登録されています。操作内容を作り直してください"
                    );
                    ensure!(
                        target
                            .parent()
                            .context("移動先がありません")?
                            .canonicalize()?
                            == target.parent().unwrap(),
                        "移動先フォルダが変更されています"
                    );
                    if item.copied_hash.is_some() && target.try_exists()? {
                        self.finish_verified_copy(id, ordinal, item, &source, target, &expected)
                            .await?;
                    } else {
                        ensure!(
                            !target.try_exists()?
                                || source
                                    .to_string_lossy()
                                    .eq_ignore_ascii_case(&target.to_string_lossy()),
                            crate::error::AppError::new(
                                crate::error::ErrorCode::AlreadyExists,
                                "移動先に同名のファイルがあります"
                            )
                        );
                        item.public.state = OperationState::Executing;
                        self.save_item(id, ordinal, item).await?;
                        let from = source.clone();
                        let to = target.clone();
                        let moved =
                            tokio::task::spawn_blocking(move || move_no_replace(&from, &to))
                                .await?;
                        if let Err(error) = moved {
                            if !same_volume_error(&error) {
                                return Err(error.into());
                            }
                            self.copy_across_volume(id, ordinal, item, &source, target, &expected)
                                .await?;
                        }
                    }
                    item.public.state = OperationState::Moved;
                    self.save_item(id, ordinal, item).await?;
                    self.set_asset_path_after_move(item, target).await?;
                }
            }
        }
        item.public.state = OperationState::Completed;
        item.public.message = None;
        self.save_item(id, ordinal, item).await
    }
    pub(super) async fn copy_across_volume(
        &self,
        id: &str,
        ordinal: i64,
        item: &mut JournalItem,
        source: &Path,
        target: &Path,
        expected: &Fingerprint,
    ) -> Result<()> {
        let staging = target
            .parent()
            .unwrap()
            .join(format!(".eagleclone-{id}-{ordinal}.partial"));
        if staging.try_exists()? {
            ensure!(
                item.staging_identity.is_some()
                    && storage::identity(&staging) == item.staging_identity,
                "一時コピーの所有を確認できません。ファイルを保持しています"
            );
        }
        item.staging = Some(staging.to_string_lossy().into());
        self.save_item(id, ordinal, item).await?;
        let stage_path = staging.clone();
        let exists = staging.try_exists()?;
        let output = tokio::task::spawn_blocking(move || {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(!exists)
                .open(stage_path)
        })
        .await??;
        item.staging_identity = storage::identity(&staging);
        self.save_item(id, ordinal, item).await?;
        let from = source.to_path_buf();
        let stage = staging.clone();
        let snapshot = expected.clone();
        let hash = tokio::task::spawn_blocking(move || -> Result<String> {
            unchanged(&from, &snapshot)?;
            let mut input = std::fs::File::open(&from)?;
            let mut output = output;
            output.set_len(0)?;
            let mut buffer = [0; 65536];
            loop {
                let n = input.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                output.write_all(&buffer[..n])?;
            }
            output
                .set_times(std::fs::FileTimes::new().set_modified(input.metadata()?.modified()?))?;
            output.sync_all()?;
            drop(output);
            unchanged(&from, &snapshot)?;
            let original = digest(&from)?;
            ensure!(original == digest(&stage)?, "コピーの検証に失敗しました");
            Ok(original)
        })
        .await??;
        item.copied_hash = Some(hash);
        item.target_snapshot = Some(fingerprint(&staging)?);
        item.public.state = OperationState::Prepared;
        self.save_item(id, ordinal, item).await?;
        let stage = staging.clone();
        let to = target.to_path_buf();
        tokio::task::spawn_blocking(move || move_no_replace(&stage, &to)).await??;
        self.finish_verified_copy(id, ordinal, item, source, target, expected)
            .await
    }
    pub(super) async fn finish_verified_copy(
        &self,
        id: &str,
        ordinal: i64,
        item: &mut JournalItem,
        source: &Path,
        target: &Path,
        expected: &Fingerprint,
    ) -> Result<()> {
        let copied = item
            .target_snapshot
            .as_ref()
            .context("コピー先の情報がありません")?;
        ensure!(
            copied.identity.is_some() && storage::identity(target) == copied.identity,
            "コピー先の所有を確認できません。両方のファイルを保持しています"
        );
        let original = source.to_path_buf();
        let copied_path = target.to_path_buf();
        let snapshot = expected.clone();
        let hash = item.copied_hash.clone().context("検証値がありません")?;
        let target_identity = copied.identity.clone();
        tokio::task::spawn_blocking(move || -> Result<()> {
            delete_verified_source(&original, &copied_path, &snapshot, &hash, &target_identity)
        })
        .await??;
        item.verified_source_removed = expected.identity.is_some();
        item.public.state = OperationState::Moved;
        self.save_item(id, ordinal, item).await
    }
    /// Moving a file into a registered folder sorts it out of 「インポート」.
    pub(super) async fn moved_out_of_inbox(&self, id: &str) -> Result<()> {
        let mut connection = self.db.acquire().await?;
        crate::inbox::leave(&mut connection, &[id.to_owned()]).await
    }
    pub(super) async fn set_asset_path_after_move(&self, item: &JournalItem, path: &Path) -> Result<()> {
        let handover = if item.verified_source_removed {
            let old = item.source_snapshot.as_ref().and_then(|s| s.identity.as_deref())
                .context("移動前のFile IDが見つかりません")?;
            let new = item.target_snapshot.as_ref().and_then(|s| s.identity.as_deref())
                .context("移動先のFile IDが見つかりません")?;
            Some((old, new))
        } else {
            None
        };
        self.update_moved_asset_path(&item.public.asset_id, path, handover).await
    }

    async fn update_moved_asset_path(&self, id: &str, path: &Path, handover: Option<(&str, &str)>) -> Result<()> {
        let asset = self.asset(id).await?;
        let text = path.to_string_lossy().to_string();
        // The shown name follows a renamed file unless it was given its own.
        let old_file = Path::new(&asset.path).file_name();
        let name = match (old_file, path.file_name()) {
            (Some(old), Some(new)) if old.to_string_lossy() == asset.name => {
                new.to_string_lossy().to_string()
            }
            _ => asset.name.clone(),
        };
        let mut tx = self.db.begin().await?;
        let held = handover.map(|_| crate::video::open_source(path)).transpose()?;
        let identity = match &held {
            Some(file) => storage::identity_file(file),
            None => storage::identity(path),
        };
        if let Some((old, new)) = handover {
            ensure!(identity.as_deref() == Some(new), crate::error::AppError::source_replaced());
            let registered: Option<String> = sqlx::query_scalar("SELECT identity FROM assets WHERE id=?")
                .bind(id).fetch_one(&mut *tx).await?;
            ensure!(matches!(registered.as_deref(), Some(current) if current == old || current == new),
                crate::error::AppError::source_replaced());
            sqlx::query("INSERT OR IGNORE INTO verified_file_moves(asset_id,old_identity,new_identity) VALUES(?,?,?)")
                .bind(id).bind(old).bind(new).execute(&mut *tx).await?;
        }
        sqlx::query("UPDATE assets SET path=?,identity=?,missing=0,name=?,search=? WHERE id=?")
            .bind(&text)
            .bind(identity)
            .bind(&name)
            .bind(normalized(&format!(
                "{} {} {} {}",
                name, text, asset.tags, asset.note
            )))
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
    pub(super) async fn apply_relink(&self, item: &JournalItem) -> Result<()> {
        let target = PathBuf::from(item.public.target.as_ref().unwrap());
        let original = self.asset(&item.public.asset_id).await?;
        let mut tx = self.db.begin().await?;
        let mut tags = original.tags;
        let mut note = original.note;
        let mut rating = original.rating;
        if let Some(snapshot) = &item.merge_target {
            let current = self.asset(&snapshot.id).await?;
            ensure!(
                (
                    &current.path,
                    &current.name,
                    &current.tags,
                    &current.note,
                    current.rating
                ) == (
                    &snapshot.path,
                    &snapshot.name,
                    &snapshot.tags,
                    &snapshot.note,
                    snapshot.rating
                ),
                "再リンク先の情報が変更されました。確認をやり直してください"
            );
            let mut unique = std::collections::HashSet::new();
            tags = format!("{tags},{}", current.tags)
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty() && unique.insert((*s).to_owned()))
                .collect::<Vec<_>>()
                .join(",");
            if !current.note.is_empty() && current.note != note {
                if !note.is_empty() {
                    note.push_str("\n\n--- 再リンク先のメモ ---\n");
                }
                note.push_str(&current.note);
            }
            rating = rating.max(current.rating);
            sqlx::query("INSERT OR IGNORE INTO collection_assets SELECT collection_id,? FROM collection_assets WHERE asset_id=?").bind(&original.id).bind(&current.id).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM collection_assets WHERE asset_id=?")
                .bind(&current.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM asset_colors WHERE asset_id=?")
                .bind(&current.id)
                .execute(&mut *tx)
                .await?;
            crate::annotations::transfer(&mut tx, &current.id, &original.id).await?;
            crate::pdf_bookmarks::transfer(&mut tx, &current.id, &original.id).await?;
            crate::pdf_readings::transfer(&mut tx, &current.id, &original.id).await?;
            crate::collector::transfer(&mut tx, &current.id, &original.id).await?;
            sqlx::query("DELETE FROM assets WHERE id=?")
                .bind(&current.id)
                .execute(&mut *tx)
                .await?;
        }
        let path = target.to_string_lossy().to_string();
        sqlx::query("UPDATE assets SET path=?,identity=?,missing=0,modified='',thumbnail=NULL,duration_ms=NULL,video_codec=NULL,tags=?,note=?,rating=?,search=? WHERE id=?")
            .bind(&path).bind(storage::identity(&target)).bind(&tags).bind(&note).bind(rating).bind(normalized(&format!("{} {path} {tags} {note}",original.name))).bind(&original.id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }
}
