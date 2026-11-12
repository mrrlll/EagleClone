//! Built-in plugins that can be turned on and off in the settings.
//!
//! Only the sheet plugin exists so far. While it is off, CSV and Excel files
//! are not registered, and those already registered stay in the library but
//! are left out of every search (see `hidden_formats` in `search::scoped`).
use crate::{documents, Catalog};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::atomic::Ordering};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ts_rs::TS)]
pub struct PluginSettings {
    /// CSV and Excel files: sheet view and formulas.
    pub sheets: bool,
}

impl Catalog {
    pub fn sheets_enabled(&self) -> bool {
        self.sheets_enabled.load(Ordering::Relaxed)
    }
    /// Whether a file is registered: a known format whose plugin, if any, is on.
    pub fn supports(&self, path: &Path) -> bool {
        crate::jobs::supported(path) && (!documents::is_sheet(path) || self.sheets_enabled())
    }
    pub async fn plugin_settings(&self) -> Result<PluginSettings> {
        Ok(PluginSettings {
            sheets: self.sheets_enabled(),
        })
    }
    /// Returns whether a plugin was turned on, so the caller can rescan the
    /// sources for files that were skipped while it was off.
    pub async fn save_plugin_settings(&self, settings: PluginSettings) -> Result<bool> {
        let was = self.sheets_enabled();
        let mut tx = self.db.begin().await?;
        for format in documents::SHEETS {
            if settings.sheets {
                sqlx::query("DELETE FROM hidden_formats WHERE format=?")
                    .bind(format)
                    .execute(&mut *tx)
                    .await?;
            } else {
                sqlx::query("INSERT OR IGNORE INTO hidden_formats VALUES(?)")
                    .bind(format)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        self.sheets_enabled.store(settings.sheets, Ordering::Relaxed);
        if !settings.sheets {
            self.sheet_sessions.clear();
        }
        Ok(settings.sheets && !was)
    }
}
