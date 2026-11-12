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
