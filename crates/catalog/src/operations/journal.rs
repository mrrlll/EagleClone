//! The operation journal: stored plans, their state, and recovery after a crash.
use super::*;

impl Catalog {
    pub async fn asset(&self, id: &str) -> Result<Asset> {
        let row = sqlx::query("SELECT * FROM assets WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        Ok(asset_from_row(&row))
    }
    pub(super) async fn save_item(&self, id: &str, ordinal: i64, item: &JournalItem) -> Result<()> {
        sqlx::query("UPDATE operation_items SET payload=? WHERE operation_id=? AND ordinal=?")
            .bind(serde_json::to_string(item)?)
            .bind(id)
            .bind(ordinal)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub(super) async fn operation_state(&self, id: &str, state: OperationState) -> Result<()> {
        sqlx::query("UPDATE operations SET state=? WHERE id=?")
            .bind(state.db()?)
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub async fn operation(&self, id: &str) -> Result<OperationPlan> {
        let row = sqlx::query("SELECT * FROM operations WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        let total = sqlx::query_scalar("SELECT count(*) FROM operation_items WHERE operation_id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT payload FROM operation_items WHERE operation_id=? ORDER BY ordinal LIMIT 256",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        let items = rows
            .iter()
            .map(|s| serde_json::from_str::<JournalItem>(s).map(|j| j.public))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(OperationPlan {
            id: id.into(),
            kind: row.get("kind"),
            state: serde_json::from_str(&format!("\"{}\"", row.get::<String, _>("state")))?,
            created_ms: row.get("created_ms"),
            total,
            items,
        })
    }
    pub async fn pending_operations(&self) -> Result<Vec<OperationPlan>> {
        let ids:Vec<String>=sqlx::query_scalar("SELECT id FROM operations WHERE state NOT IN ('completed','cancelled') ORDER BY created_ms DESC LIMIT 100").fetch_all(&self.db).await?;
        let mut plans = vec![];
        for id in ids {
            plans.push(self.operation(&id).await?);
        }
        Ok(plans)
    }
    pub async fn move_change_paths(&self, id: &str) -> Result<Vec<String>> {
        // The dialog only fetches the first page of the operation. The scan
        // also needs old paths to follow any registered directory that moved.
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT payload FROM operation_items WHERE operation_id=?")
                .bind(id)
                .fetch_all(&self.db)
                .await?;
        let mut paths = Vec::new();
        for payload in rows {
            let item: JournalItem = serde_json::from_str(&payload)?;
            paths.push(item.public.source);
            paths.extend(item.public.target);
        }
        Ok(paths)
    }
    pub async fn cancel_operation(&self, id: &str) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        let plan = self.operation(id).await?;
        ensure!(
            matches!(
                plan.state,
                OperationState::Planned | OperationState::NeedsReview
            ),
            "実行中の操作は終了後に確認してください"
        );
        if plan.kind == "rename" && plan.state == OperationState::NeedsReview {
            // A failed catalog update can leave the file already at its destination.
            let payload: String = sqlx::query_scalar(
                "SELECT payload FROM operation_items WHERE operation_id=? LIMIT 1",
            )
            .bind(id)
            .fetch_one(&self.db)
            .await?;
            let item: JournalItem = serde_json::from_str(&payload)?;
            if let Some(target) = item.public.target.as_ref() {
                ensure!(
                    !rename_reached_target(&item, Path::new(target))?,
                    "ファイル名は変更済みです。未完了の操作から再試行してください"
                );
            }
        }
        if plan.kind == "copy" {
            self.cancel_paste_staging(id).await?;
        }
        self.operation_state(id, OperationState::Cancelled).await
    }
    pub(super) async fn store_operation(
        &self,
        kind: &str,
        planned: Vec<JournalItem>,
    ) -> Result<OperationPlan> {
        let id = uuid::Uuid::new_v4().to_string();
        self.store_operation_as(&id, kind, planned).await
    }
    pub(super) async fn store_operation_as(
        &self,
        id: &str,
        kind: &str,
        planned: Vec<JournalItem>,
    ) -> Result<OperationPlan> {
        let mut tx = self.db.begin().await?;
        sqlx::query("INSERT INTO operations VALUES(?,?,?,?)")
            .bind(id)
            .bind(kind)
            .bind("planned")
            .bind(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)?
                    .as_secs_f64()
                    * 1000.0,
            )
            .execute(&mut *tx)
            .await?;
        for (ordinal, item) in planned.into_iter().enumerate() {
            sqlx::query("INSERT INTO operation_items VALUES(?,?,?)")
                .bind(id)
                .bind(ordinal as i64)
                .bind(serde_json::to_string(&item)?)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.operation(id).await
    }
    pub async fn recover_operations(&self) -> Result<()> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM operations WHERE state IN ('executing','needs_review')",
        )
        .fetch_all(&self.db)
        .await?;
        for id in ids {
            let kind: String = sqlx::query_scalar("SELECT kind FROM operations WHERE id=?")
                .bind(&id)
                .fetch_one(&self.db)
                .await?;
            let rows =
                sqlx::query("SELECT ordinal,payload FROM operation_items WHERE operation_id=?")
                    .bind(&id)
                    .fetch_all(&self.db)
                    .await?;
            for row in rows {
                let ordinal: i64 = row.get("ordinal");
                let mut item: JournalItem = serde_json::from_str(&row.get::<String, _>("payload"))?;
                if item.public.state == OperationState::Completed
                    || item.public.state == OperationState::Planned
                {
                    continue;
                }
                let source = PathBuf::from(&item.public.source);
                if self.asset(&item.public.asset_id).await.is_err()
                    || source.try_exists().is_err()
                    || item
                        .public
                        .target
                        .as_ref()
                        .is_some_and(|p| Path::new(p).try_exists().is_err())
                {
                    item.public.state = OperationState::NeedsReview;
                    item.public.message =
                        Some("登録情報またはファイルへのアクセスを確認してください".into());
                    self.save_item(&id, ordinal, &item).await?;
                    continue;
                }
                if kind == "relink"
                    && self.asset(&item.public.asset_id).await?.path
                        == item.public.target.as_deref().unwrap_or("")
                {
                    item.public.state = OperationState::Completed;
                    item.public.message = None;
                    self.save_item(&id, ordinal, &item).await?;
                    continue;
                }
                if let (Some(target), Some(_expected)) =
                    (&item.public.target, &item.source_snapshot)
                {
                    let target = PathBuf::from(target);
                    if !source.try_exists()?
                        && target.try_exists()?
                        && owns_destination(&item, &target)
                    {
                        match self.set_asset_path(&item.public.asset_id, &target).await {
                            Ok(()) => {
                                if kind == "move" {
                                    self.moved_out_of_inbox(&item.public.asset_id).await?;
                                }
                                item.public.state = OperationState::Completed;
                                item.public.message = None;
                            }
                            Err(error) => {
                                item.public.state = OperationState::NeedsReview;
                                item.public.message =
                                    Some(format!("移動先の登録情報を確認してください: {error:#}"));
                            }
                        }
                    } else {
                        item.public.state = OperationState::NeedsReview;
                        item.public.message = Some(
                            "中断した操作です。ファイルの状態を確認してから再実行してください"
                                .into(),
                        );
                    }
                } else if item.trash_confirmed && !source.try_exists()? {
                    sqlx::query("UPDATE assets SET missing=1 WHERE id=?")
                        .bind(&item.public.asset_id)
                        .execute(&self.db)
                        .await?;
                    item.public.state = OperationState::Completed;
                } else {
                    item.public.state = OperationState::NeedsReview;
                    item.public.message =
                        Some("中断した操作です。ファイルを確認してください".into());
                }
                self.save_item(&id, ordinal, &item).await?;
            }
            let unfinished:i64=sqlx::query_scalar("SELECT count(*) FROM operation_items WHERE operation_id=? AND json_extract(payload,'$.public.state')<>'completed'").bind(&id).fetch_one(&self.db).await?;
            self.operation_state(
                &id,
                if unfinished == 0 {
                    OperationState::Completed
                } else {
                    OperationState::NeedsReview
                },
            )
            .await?;
        }
        Ok(())
    }
}
