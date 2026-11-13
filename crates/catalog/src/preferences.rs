use crate::{search::Sort, Catalog};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ViewMode {
    Grid,
    List,
    Masonry,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DisplayPreferences {
    pub view: ViewMode,
    pub size: f64,
    pub left_width: f64,
    pub right_width: f64,
    pub sort: Sort,
    pub descending: bool,
}
impl DisplayPreferences {
    fn validate(&self) -> Result<()> {
        ensure!(
            (100.0..=280.0).contains(&self.size)
                && (160.0..=400.0).contains(&self.left_width)
                && (220.0..=450.0).contains(&self.right_width),
            crate::error::AppError::new(
                crate::error::ErrorCode::InvalidInput,
                "表示設定の値が範囲外です"
            )
        );
        Ok(())
    }
}
impl Catalog {
    pub async fn clear_display_preferences(&self) -> Result<()> {
        sqlx::query("DELETE FROM display_preferences WHERE id=1")
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub async fn display_preferences(&self) -> Result<Option<DisplayPreferences>> {
        let value: Option<String> =
            sqlx::query_scalar("SELECT value FROM display_preferences WHERE id=1")
                .fetch_optional(&self.db)
                .await?;
        value
            .map(|value| {
                let preferences: DisplayPreferences = serde_json::from_str(&value)?;
                preferences.validate()?;
                Ok(preferences)
            })
            .transpose()
    }
    pub async fn save_display_preferences(&self, preferences: DisplayPreferences) -> Result<()> {
        preferences.validate()?;
        sqlx::query("INSERT INTO display_preferences(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value")
            .bind(serde_json::to_string(&preferences)?).execute(&self.db).await?;
        Ok(())
    }
}

impl Catalog {
    /// A piece of UI state saved with the library (e.g. the last location).
    pub async fn ui_state(&self, key: &str) -> Result<Option<String>> {
        Ok(sqlx::query_scalar("SELECT value FROM ui_state WHERE key=?")
            .bind(key)
            .fetch_optional(&self.db)
            .await?)
    }
    pub async fn save_ui_state(&self, key: &str, value: &str) -> Result<()> {
        ensure!(
            !key.is_empty() && key.len() <= 64 && value.len() <= 64 * 1024,
            crate::error::AppError::new(
                crate::error::ErrorCode::InvalidInput,
                "保存する画面の状態が大きすぎます"
            )
        );
        sqlx::query("INSERT INTO ui_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
            .bind(key)
            .bind(value)
            .execute(&self.db)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn ui_state_survives_a_reopen() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let cat = Catalog::open(temp.path()).await?;
        assert!(cat.ui_state("location").await?.is_none());
        cat.save_ui_state("location", "{\"a\":1}").await?;
        cat.save_ui_state("location", "{\"a\":2}").await?;
        assert!(cat.save_ui_state("", "x").await.is_err());
        cat.db.close().await;
        let reopened = Catalog::open(temp.path()).await?;
        assert_eq!(reopened.ui_state("location").await?.as_deref(), Some("{\"a\":2}"));
        Ok(())
    }
    use super::*;
    #[tokio::test]
    async fn preferences_survive_a_reopen_and_invalid_values_do_not_replace_them() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let cat = Catalog::open(temp.path()).await?;
        assert!(cat.display_preferences().await?.is_none());
        let preferences = DisplayPreferences {
            view: ViewMode::Masonry,
            size: 210.0,
            left_width: 250.5,
            right_width: 330.25,
            sort: Sort::Name,
            descending: true,
        };
        cat.save_display_preferences(preferences.clone()).await?;
        let mut invalid = preferences.clone();
        invalid.size = 0.0;
        assert!(cat.save_display_preferences(invalid).await.is_err());
        cat.db.close().await;
        let reopened = Catalog::open(temp.path()).await?;
        let restored = reopened.display_preferences().await?.unwrap();
        assert_eq!(
            serde_json::to_value(restored)?,
            serde_json::to_value(preferences)?
        );
        reopened.clear_display_preferences().await?;
        assert!(reopened.display_preferences().await?.is_none());
        Ok(())
    }
}
