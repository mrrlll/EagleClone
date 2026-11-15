//! 「インポート」: files added without a folder wait here until they are sorted
//! into a folder (or moved into a registered folder on disk).
use crate::{selection::Selection, Catalog};
use anyhow::Result;
use sqlx::{QueryBuilder, Sqlite};
use std::path::Path;

pub(crate) fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
        * 1000.
}

/// Takes the listed files out of 「インポート」 inside a caller's transaction.
pub(crate) async fn leave(tx: &mut sqlx::SqliteConnection, ids: &[String]) -> Result<()> {
    for chunk in ids.chunks(500) {
        let mut q: QueryBuilder<Sqlite> = QueryBuilder::new(
            "UPDATE assets SET inbox_ms=NULL WHERE inbox_ms IS NOT NULL AND id IN (",
        );
        let mut list = q.separated(",");
        for id in chunk {
            list.push_bind(id.clone());
        }
        q.push(")");
        q.build().execute(&mut *tx).await?;
    }
    Ok(())
}

impl Catalog {
    /// Puts a file that was just added (indexed at or after `since_ms`) into
    /// 「インポート」, unless it already belongs to a folder. A file that was
    /// registered before keeps its place.
    pub(crate) async fn enter_inbox(&self, path: &Path, since_ms: f64) -> Result<()> {
        sqlx::query("UPDATE assets SET inbox_ms=? WHERE path=? AND inbox_ms IS NULL AND deleted_ms IS NULL AND indexed_ms>=? AND NOT EXISTS(SELECT 1 FROM collection_assets ca WHERE ca.asset_id=assets.id)")
            .bind(now_ms())
            .bind(path.to_string_lossy().as_ref())
            .bind(since_ms)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    /// 「インポートから外す」.
    pub async fn leave_inbox(&self, selection: Selection) -> Result<u32> {
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(&selection).await?;
        let mut tx = self.db.begin().await?;
        leave(&mut tx, &ids).await?;
        tx.commit().await?;
        Ok(ids.len() as u32)
    }
}
