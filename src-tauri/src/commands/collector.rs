use crate::*;

#[tauri::command]
pub(crate) async fn collector_entries(
    cat: State<'_, SharedCatalog>,
    asset_id: Option<String>,
    offset: i64,
) -> Result<catalog::collector::CollectorPage, AppError> {
    Ok(cat.collector_entries(asset_id.as_deref(), offset).await?)
}
#[tauri::command]
pub(crate) async fn collector_folder(
    cat: State<'_, SharedCatalog>,
) -> Result<Option<String>, AppError> {
    Ok(cat
        .collector_folder()
        .await?
        .map(|p| p.to_string_lossy().to_string()))
}
#[tauri::command]
pub(crate) async fn set_collector_folder(
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<String, AppError> {
    Ok(cat.set_collector_folder(&path).await?)
}
#[tauri::command]
pub(crate) async fn retry_collector(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    Ok(cat.retry_collector(&id).await?)
}
#[tauri::command]
pub(crate) async fn discard_collector(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    Ok(cat.discard_collector(&id).await?)
}
#[tauri::command]
pub(crate) async fn open_collector_page(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let url = cat.collector_page_url(&id).await?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(command_error)
}
/// Opens a link from a Markdown document in the default browser.
#[tauri::command]
pub(crate) fn open_link(app: tauri::AppHandle, url: String) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
    {
        return Err(AppError::new(
            catalog::error::ErrorCode::InvalidInput,
            "http・https・mailto のリンクだけを開けます",
        ));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(command_error)
}
#[tauri::command]
pub(crate) async fn setup_browser_collector(
    cat: State<'_, SharedCatalog>,
    uninstall: bool,
) -> Result<String, AppError> {
    Ok(collector_setup::setup(&cat.directory, uninstall).await?)
}
