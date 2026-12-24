use crate::{documents, Catalog};
use anyhow::{ensure, Context, Result};
use sqlx::Row;
use std::path::PathBuf;

#[cfg(windows)]
pub use crate::storage::identity_file;

impl Catalog {
    /// Removes only the app-owned directory for a permanently purged record.
    pub(crate) async fn remove_html_data(&self, id: &str) {
        if !uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
            return;
        }
        let directory = self.directory.join("html-works");
        let work = directory.join(id);
        for path in [&directory, &work] {
            let Ok(info) = tokio::fs::symlink_metadata(path).await else {
                return;
            };
            if !info.is_dir() || info.is_symlink() {
                return;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if info.file_attributes() & 0x400 != 0 {
                    return;
                }
            }
        }
        // A WebView child may still hold its UDF briefly. Startup retries any
        // purge that could not be cleaned while the browser was exiting.
        let _ = tokio::fs::remove_dir_all(work).await;
    }

    pub async fn recover_purged_html_data(&self) -> Result<()> {
        let root = self.directory.join("html-works");
        let Ok(info) = tokio::fs::symlink_metadata(&root).await else {
            return Ok(());
        };
        if !info.is_dir() || info.is_symlink() {
            return Ok(());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if info.file_attributes() & 0x400 != 0 {
                return Ok(());
            }
        }
        let mut list = tokio::fs::read_dir(root).await?;
        while let Some(entry) = list.next_entry().await? {
            let Some(id) = entry.file_name().into_string().ok() else {
                continue;
            };
            if !uuid::Uuid::parse_str(&id).is_ok_and(|uuid| uuid.to_string() == id) {
                continue;
            }
            let purged: bool = sqlx::query_scalar(
                "SELECT NOT EXISTS(SELECT 1 FROM assets WHERE id=? AND purged=0)",
            )
            .bind(&id)
            .fetch_one(&self.db)
            .await?;
            if purged {
                self.remove_html_data(&id).await;
            }
        }
        Ok(())
    }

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
