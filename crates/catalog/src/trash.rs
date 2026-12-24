//! In-app trash. Trashing hides a file from the library without touching the
//! original; restoring brings it back with its tags, notes and folders.
//! Emptying the trash forgets the metadata but keeps a hidden placeholder row,
//! because this is a reference catalog: deleting the row outright would let
//! the next scan of the file's folder register the original again.
use crate::{selection::Selection, Catalog};
use anyhow::{ensure, Result};
use sqlx::{QueryBuilder, Sqlite};

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}
fn bind_ids(q: &mut QueryBuilder<'_, Sqlite>, ids: &[String]) {
    q.push(" id IN (");
    let mut separated = q.separated(",");
    for id in ids {
        separated.push_bind(id.clone());
    }
    separated.push_unseparated(")");
}

impl Catalog {
    /// Moves the selected files into the trash. Returns the ids that moved,
    /// so the caller can offer an undo for exactly those files.
    pub async fn trash_selection(&self, selection: Selection) -> Result<Vec<String>> {
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(&selection).await?;
        ensure!(!ids.is_empty(), "ファイルを選択してください");
        let now = now_ms();
        let mut moved = Vec::with_capacity(ids.len());
        let mut tx = self.db.begin().await?;
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new("UPDATE assets SET deleted_ms=");
            q.push_bind(now).push(" WHERE deleted_ms IS NULL AND");
            bind_ids(&mut q, chunk);
            q.push(" RETURNING id");
            moved.extend(q.build_query_scalar::<String>().fetch_all(&mut *tx).await?);
        }
        tx.commit().await?;
        Ok(moved)
    }
    /// Takes the selected files out of the trash.
    pub async fn restore_selection(&self, selection: Selection) -> Result<u32> {
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(&selection).await?;
        ensure!(!ids.is_empty(), "ファイルを選択してください");
        let mut changed = 0;
        let mut tx = self.db.begin().await?;
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new(
                "UPDATE assets SET deleted_ms=NULL WHERE deleted_ms IS NOT NULL AND purged=0 AND",
            );
            bind_ids(&mut q, chunk);
            changed += q.build().execute(&mut *tx).await?.rows_affected();
        }
        tx.commit().await?;
        Ok(changed as u32)
    }
    /// Permanently removes the selected trashed files from the library.
    /// Files that are not in the trash are left alone.
    pub async fn purge_selection(&self, selection: Selection) -> Result<u32> {
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(&selection).await?;
        ensure!(!ids.is_empty(), "ファイルを選択してください");
        self.purge(&ids).await
    }
    /// Permanently removes everything in the trash from the library.
    pub async fn empty_trash(&self) -> Result<u32> {
        let _guard = self.mutation_gate.write().await;
        let ids: Vec<String> =
            sqlx::query_scalar("SELECT id FROM assets WHERE deleted_ms IS NOT NULL AND purged=0")
                .fetch_all(&self.db)
                .await?;
        self.purge(&ids).await
    }
    async fn purge(&self, ids: &[String]) -> Result<u32> {
        let mut changed = 0;
        let mut purged = Vec::new();
        let mut tx = self.db.begin().await?;
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new(
                "UPDATE assets SET purged=1,tags='',note='',rating=0,search='' WHERE deleted_ms IS NOT NULL AND purged=0 AND",
            );
            bind_ids(&mut q, chunk);
            q.push(" RETURNING id");
            let removed = q.build_query_scalar::<String>().fetch_all(&mut *tx).await?;
            changed += removed.len() as u64;
            purged.extend(removed);
            let mut q = QueryBuilder::new(
                "DELETE FROM collection_assets WHERE asset_id IN (SELECT id FROM assets WHERE purged=1 AND",
            );
            bind_ids(&mut q, chunk);
            q.push(")");
            q.build().execute(&mut *tx).await?;
        }
        tx.commit().await?;
        for id in purged {
            self.remove_html_data(&id).await;
        }
        Ok(changed as u32)
    }
}
