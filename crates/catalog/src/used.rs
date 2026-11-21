//! "最近使用": remembers when each file was last opened.
use crate::Catalog;
use anyhow::Result;

impl Catalog {
    /// Records that a file was opened now. Unknown ids are ignored.
    pub async fn mark_used(&self, id: &str) -> Result<()> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis() as f64;
        sqlx::query("UPDATE assets SET used_ms=? WHERE id=?")
            .bind(now)
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn asset_reads_return_recorded_dates() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(dir.path()).await?;
        sqlx::query(
            "INSERT INTO assets(id,path,name,modified_ms) VALUES('one','one.png','one',1234)",
        )
        .execute(&catalog.db)
        .await?;
        assert_eq!(catalog.asset("one").await?.used_ms, None);
        catalog.mark_used("one").await?;
        let asset = catalog.asset("one").await?;
        assert_eq!(asset.modified_ms, 1234.);
        assert!(asset.used_ms.is_some_and(|timestamp| timestamp > 0.));
        let page = catalog
            .search(crate::search::SearchRequest::default())
            .await?;
        assert_eq!(page.items[0].modified_ms, asset.modified_ms);
        assert_eq!(page.items[0].used_ms, asset.used_ms);
        Ok(())
    }
}
