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
    #[serde(default = "default_explorer_share")]
    pub explorer_share: f64,
    pub sort: Sort,
    pub descending: bool,
}
fn default_explorer_share() -> f64 {
    40.0
}
impl DisplayPreferences {
    fn validate(&self) -> Result<()> {
        ensure!(
            (100.0..=280.0).contains(&self.size)
                && (160.0..=400.0).contains(&self.left_width)
                && (220.0..=450.0).contains(&self.right_width)
                && (20.0..=80.0).contains(&self.explorer_share),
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

/// The 環境設定 screen. Every field falls back to its default when missing or
/// unreadable, so older and newer versions read each other's settings.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub pane_layout: PaneLayout,
    pub explorer_position: ExplorerPosition,
    pub general: GeneralSettings,
    pub sidebar: SidebarSettings,
    pub controls: ControlSettings,
    pub preview: PreviewSettings,
    pub capture: CaptureSettings,
    pub notifications: NotificationSettings,
    pub inspector: InspectorSettings,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PaneLayout {
    Four,
    #[default]
    #[serde(other)]
    Three,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ExplorerPosition {
    Right,
    Top,
    Bottom,
    #[default]
    #[serde(other)]
    Left,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct InspectorSettings {
    pub order: Vec<String>,
    pub hidden: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct GeneralSettings {
    /// Page zoom in percent (50–200).
    pub zoom: u16,
    pub show_counts: bool,
    /// Start with Windows (hidden in the tray).
    pub autostart: bool,
    /// ✕ hides the window to the tray instead of quitting.
    pub close_to_tray: bool,
    pub external_separate_window: bool,
    pub external_import_directory: String,
    pub explorer_tabs: bool,
    pub reader_tabs: bool,
}
impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            zoom: 100,
            show_counts: true,
            autostart: false,
            close_to_tray: true,
            external_separate_window: false,
            external_import_directory: String::new(),
            explorer_tabs: false,
            reader_tabs: false,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum FolderDoubleClick {
    Edit,
    #[default]
    #[serde(other)]
    Toggle,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct SidebarSettings {
    /// Fixed rows (インポート, 未分類…) turned off.
    pub hidden: Vec<String>,
    pub folder_double_click: FolderDoubleClick,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DoubleClickAction {
    DefaultApp,
    #[default]
    #[serde(other)]
    Preview,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SpaceAction {
    Scroll,
    #[default]
    #[serde(other)]
    Preview,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct ControlSettings {
    /// Ctrl + wheel changes the thumbnail size.
    pub wheel_zoom: bool,
    /// Animated files play while the pointer rests on them.
    pub hover_animation: bool,
    pub double_click: DoubleClickAction,
    pub space: SpaceAction,
}
impl Default for ControlSettings {
    fn default() -> Self {
        Self {
            wheel_zoom: true,
            hover_animation: true,
            double_click: DoubleClickAction::Preview,
            space: SpaceAction::Preview,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Smoothing {
    Pixelated,
    #[default]
    #[serde(other)]
    Smooth,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MediaDisplay {
    Viewer,
    #[default]
    #[serde(other)]
    Overlay,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct PreviewSettings {
    /// How enlarged images are drawn.
    pub smoothing: Smoothing,
    /// A checkerboard behind transparent images.
    pub transparency_grid: bool,
    pub video_autoplay: bool,
    /// Videos of 30 seconds or less repeat.
    pub loop_short_videos: bool,
    pub media_display: MediaDisplay,
}
impl Default for PreviewSettings {
    fn default() -> Self {
        Self {
            smoothing: Smoothing::Smooth,
            transparency_grid: true,
            video_autoplay: false,
            loop_short_videos: false,
            media_display: MediaDisplay::Overlay,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct CaptureSettings {
    /// Tag screenshots and pasted images with "Screenshot".
    pub auto_tag: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct NotificationSettings {
    /// A notice when the browser extension added images.
    pub collector: bool,
}
impl Default for NotificationSettings {
    fn default() -> Self {
        Self { collector: true }
    }
}

impl AppSettings {
    /// Brings values from an older or edited file into range.
    fn normalized(mut self) -> Self {
        self.general.zoom = self.general.zoom.clamp(50, 200);
        self.sidebar
            .hidden
            .retain(|v| !v.is_empty() && v.len() <= 32);
        self.sidebar.hidden.sort();
        self.sidebar.hidden.dedup();
        self.sidebar.hidden.truncate(32);
        for keys in [&mut self.inspector.order, &mut self.inspector.hidden] {
            let mut seen = std::collections::HashSet::new();
            keys.retain(|key| !key.is_empty() && key.len() <= 200 && seen.insert(key.clone()));
            keys.truncate(256);
        }
        self
    }
}

const SETTINGS_KEY: &str = "settings";
/// Where the sidebar rows were kept before there was a settings screen.
const LEGACY_HIDDEN_VIEWS: &str = "hidden-views";

impl Catalog {
    pub async fn settings(&self) -> Result<AppSettings> {
        if let Some(raw) = self.ui_state(SETTINGS_KEY).await? {
            // A damaged value falls back to the defaults instead of failing startup.
            let value: AppSettings = serde_json::from_str(&raw).unwrap_or_default();
            return Ok(value.normalized());
        }
        let mut settings = AppSettings::default();
        if let Some(raw) = self.ui_state(LEGACY_HIDDEN_VIEWS).await? {
            settings.sidebar.hidden = serde_json::from_str(&raw).unwrap_or_default();
        }
        Ok(settings.normalized())
    }
    pub async fn save_settings(&self, settings: AppSettings) -> Result<AppSettings> {
        let settings = settings.normalized();
        self.save_ui_state(SETTINGS_KEY, &serde_json::to_string(&settings)?)
            .await?;
        Ok(settings)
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
        assert_eq!(
            reopened.ui_state("location").await?.as_deref(),
            Some("{\"a\":2}")
        );
        Ok(())
    }
    use super::*;
    #[tokio::test]
    async fn settings_default_migrate_and_survive_a_reopen() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let cat = Catalog::open(temp.path()).await?;
        assert_eq!(cat.settings().await?, AppSettings::default());
        // Rows hidden before the settings screen existed carry over.
        cat.save_ui_state("hidden-views", "[\"random\",\"imports\",\"random\"]")
            .await?;
        assert_eq!(cat.settings().await?.sidebar.hidden, ["imports", "random"]);
        let mut settings = cat.settings().await?;
        settings.general.zoom = 999;
        settings.general.close_to_tray = false;
        settings.general.explorer_tabs = true;
        settings.controls.space = SpaceAction::Scroll;
        settings.pane_layout = PaneLayout::Four;
        settings.explorer_position = ExplorerPosition::Bottom;
        settings.preview.media_display = MediaDisplay::Viewer;
        settings.inspector.order = vec!["note".into(), "plugin:svg".into(), "note".into()];
        settings.inspector.hidden = vec!["palette".into()];
        let saved = cat.save_settings(settings).await?;
        assert_eq!(saved.inspector.order, ["note", "plugin:svg"]);
        assert_eq!(saved.inspector.hidden, ["palette"]);
        assert_eq!(saved.general.zoom, 200);
        assert!(saved.general.explorer_tabs);
        assert!(!saved.general.reader_tabs);
        cat.db.close().await;
        let reopened = Catalog::open(temp.path()).await?;
        assert_eq!(reopened.settings().await?, saved);
        // Unknown fields and values are ignored, missing ones take defaults.
        reopened
            .save_ui_state(
                "settings",
                r#"{"general":{"zoom":80,"future":1},"controls":{"space":"jump"},"other":{}}"#,
            )
            .await?;
        let read = reopened.settings().await?;
        assert_eq!(read.general.zoom, 80);
        assert!(read.general.show_counts);
        assert!(!read.general.explorer_tabs);
        assert!(!read.general.reader_tabs);
        assert_eq!(read.controls.space, SpaceAction::Preview);
        assert_eq!(read.pane_layout, PaneLayout::Three);
        assert_eq!(read.explorer_position, ExplorerPosition::Left);
        assert_eq!(read.preview.media_display, MediaDisplay::Overlay);
        reopened.save_ui_state("settings", "not json").await?;
        assert_eq!(reopened.settings().await?, AppSettings::default());
        Ok(())
    }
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
            explorer_share: 58.0,
            sort: Sort::Name,
            descending: true,
        };
        cat.save_display_preferences(preferences.clone()).await?;
        let mut invalid = preferences.clone();
        invalid.explorer_share = 81.0;
        assert!(cat.save_display_preferences(invalid).await.is_err());
        cat.db.close().await;
        let reopened = Catalog::open(temp.path()).await?;
        let restored = reopened.display_preferences().await?.unwrap();
        assert_eq!(
            serde_json::to_value(restored)?,
            serde_json::to_value(&preferences)?
        );
        let mut old = serde_json::to_value(&preferences)?;
        old.as_object_mut().unwrap().remove("explorerShare");
        let migrated = serde_json::from_value::<DisplayPreferences>(old)?;
        assert_eq!(migrated.explorer_share, default_explorer_share());
        reopened.clear_display_preferences().await?;
        assert!(reopened.display_preferences().await?.is_none());
        Ok(())
    }
}
