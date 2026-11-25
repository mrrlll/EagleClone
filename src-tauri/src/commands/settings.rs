use crate::*;

#[tauri::command]
pub(crate) async fn clear_preferences(cat: State<'_, SharedCatalog>) -> Result<(), AppError> {
    Ok(cat.clear_display_preferences().await?)
}
#[tauri::command]
pub(crate) async fn ui_state(
    cat: State<'_, SharedCatalog>,
    key: String,
) -> Result<Option<String>, AppError> {
    Ok(cat.ui_state(&key).await?)
}
#[tauri::command]
pub(crate) async fn save_ui_state(
    cat: State<'_, SharedCatalog>,
    key: String,
    value: String,
) -> Result<(), AppError> {
    Ok(cat.save_ui_state(&key, &value).await?)
}
/// What the 環境設定 screen shows. ログイン時に起動 is read from Windows, so
/// it is right even when the Run value was changed elsewhere.
#[tauri::command]
pub(crate) async fn get_settings(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::preferences::AppSettings, AppError> {
    let mut settings = cat.settings().await?;
    settings.general.autostart = autostart::enabled();
    Ok(settings)
}
#[tauri::command]
pub(crate) async fn save_settings(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    settings: catalog::preferences::AppSettings,
) -> Result<catalog::preferences::AppSettings, AppError> {
    // Windows first: when it refuses, nothing is saved.
    if settings.general.autostart != autostart::enabled() {
        autostart::set(settings.general.autostart)?;
    }
    let saved = cat.save_settings(settings).await?;
    apply_settings(&app, &saved);
    use tauri::Emitter;
    let _ = app.emit("settings-changed", &saved);
    Ok(saved)
}
/// The settings that the Rust side carries out.
pub(crate) fn apply_settings(app: &tauri::AppHandle, settings: &catalog::preferences::AppSettings) {
    tray::set_close_to_tray(settings.general.close_to_tray);
    for (label, window) in app.webview_windows() {
        if label == "main" || label.starts_with("viewer-") {
            let _ = window.set_zoom(f64::from(settings.general.zoom) / 100.0);
        }
    }
}
#[tauri::command]
pub(crate) async fn get_preferences(
    cat: State<'_, SharedCatalog>,
) -> Result<Option<catalog::preferences::DisplayPreferences>, AppError> {
    Ok(cat.display_preferences().await?)
}
#[tauri::command]
pub(crate) async fn save_preferences(
    cat: State<'_, SharedCatalog>,
    preferences: catalog::preferences::DisplayPreferences,
) -> Result<(), AppError> {
    Ok(cat.save_display_preferences(preferences).await?)
}
