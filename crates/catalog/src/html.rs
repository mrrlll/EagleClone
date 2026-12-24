use crate::{documents, Catalog};
use anyhow::{ensure, Context, Result};
use sqlx::Row;
use std::path::PathBuf;

#[cfg(windows)]
pub use crate::storage::identity_file;

impl Catalog {
    /// Catalog snapshot used only after an explicit open. The caller must verify
    /// the identity again on the opened file handle before reading it.
    pub async fn html_reference(&self, id: &str) -> Result<(PathBuf, String, String)> {
        let row = sqlx::query(
            "SELECT path,identity,modified FROM assets WHERE id=? AND missing=0 AND deleted_ms IS NULL AND purged=0",
        )
        .bind(id)
        .fetch_optional(&self.db)
        .await?
        .context("利用できる HTML の参照先がありません")?;
        let path = PathBuf::from(row.get::<String, _>("path"));
        ensure!(
            documents::is_html(&path)
                && !path.starts_with(&self.directory)
                && !crate::storage::is_recycle_path(&path),
            "HTML の参照先が正しくありません"
        );
        let identity = row
            .get::<Option<String>, _>("identity")
            .context("File ID がありません")?;
        Ok((path, identity, row.get("modified")))
    }
}
