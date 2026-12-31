use crate::{command_error, AppError, SharedCatalog};
use catalog::{
    search::SearchRequest,
    selection::Selection,
    tabs::{ReaderCandidate, TabFileLocation, TabScope},
    Asset,
};
use serde_json::Value;
use std::path::Path;
use tauri::{Manager, State, WebviewWindow};

#[tauri::command]
pub(crate) async fn load_tabs(
    cat: State<'_, SharedCatalog>,
    scope: TabScope,
) -> Result<Option<Value>, AppError> {
    Ok(cat.load_tabs(scope).await?)
}

#[tauri::command]
pub(crate) async fn save_tabs(
    cat: State<'_, SharedCatalog>,
    scope: TabScope,
    state: Value,
    retained_selection_keys: Option<Vec<String>>,
) -> Result<(), AppError> {
    Ok(cat.save_tabs(scope, state, retained_selection_keys).await?)
}

#[tauri::command]
pub(crate) async fn freeze_tab_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    temporary: Option<bool>,
) -> Result<Selection, AppError> {
    Ok(cat
        .snapshot_tab_selection(selection, temporary.unwrap_or_default())
        .await?)
}

#[tauri::command]
pub(crate) async fn discard_tab_selection(
    cat: State<'_, SharedCatalog>,
    key: String,
) -> Result<(), AppError> {
    Ok(cat.discard_tab_selection(&key).await?)
}

#[tauri::command]
pub(crate) async fn tab_selection_members(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    ids: Vec<String>,
) -> Result<Vec<String>, AppError> {
    Ok(cat.tab_selection_members(selection, ids).await?)
}

#[tauri::command]
pub(crate) async fn tab_asset_index(
    cat: State<'_, SharedCatalog>,
    request: SearchRequest,
    id: String,
) -> Result<Option<i64>, AppError> {
    Ok(cat.tab_asset_index(request, &id).await?)
}

#[tauri::command]
pub(crate) async fn tab_file_location(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Option<TabFileLocation>, AppError> {
    Ok(cat.tab_file_location(&id).await?)
}

#[tauri::command]
pub(crate) async fn resolve_reader_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<Asset>, AppError> {
    Ok(cat.resolve_reader_selection(selection).await?)
}

#[tauri::command]
pub(crate) async fn count_new_reader_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    existing_ids: Vec<String>,
) -> Result<u32, AppError> {
    Ok(cat
        .count_new_reader_selection(selection, existing_ids)
        .await?)
}

#[tauri::command]
pub(crate) async fn resolve_reader_selection_page(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    offset: u32,
    limit: u32,
) -> Result<Vec<ReaderCandidate>, AppError> {
    Ok(cat
        .resolve_reader_selection_page(selection, offset, limit)
        .await?)
}

#[tauri::command]
pub(crate) async fn count_new_dropped_reader_files(
    cat: State<'_, SharedCatalog>,
    paths: Vec<String>,
    existing_ids: Vec<String>,
) -> Result<u32, AppError> {
    Ok(cat
        .count_new_dropped_reader_files(paths, existing_ids)
        .await?)
}

#[tauri::command]
pub(crate) async fn reader_identity_matches(
    cat: State<'_, SharedCatalog>,
    id: String,
    original_identity: Option<String>,
    current_identity: Option<String>,
) -> Result<bool, AppError> {
    Ok(cat.reader_identity_matches(&id, original_identity.as_deref(), current_identity.as_deref()).await?)
}

#[tauri::command]
pub(crate) async fn reader_file_identity(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Option<String>, AppError> {
    Ok(cat.reader_file_identity(&id).await?)
}

fn reader_owner(window: &WebviewWindow, owner: &str) -> String {
    format!("{}:reader:{owner}", window.label())
}

fn check_owner_window(
    window: &WebviewWindow,
    cat: &SharedCatalog,
    asset: &Asset,
    owner: &str,
) -> Result<(), AppError> {
    if window
        .app_handle()
        .get_webview_window(window.label())
        .is_none()
    {
        cat.release_external_view(&asset.id, owner);
        return Err(command_error(anyhow::anyhow!(
            "ファイルを開くウィンドウが閉じられました"
        )));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_dropped_reader_file(
    window: WebviewWindow,
    cat: State<'_, SharedCatalog>,
    path: String,
    owner: String,
) -> Result<Asset, AppError> {
    let owner = reader_owner(&window, &owner);
    let asset = cat
        .open_dropped_reader_file(Path::new(&path), &owner)
        .await?;
    check_owner_window(&window, &cat, &asset, &owner)?;
    Ok(asset)
}

#[tauri::command]
pub(crate) async fn restore_reader_file(
    window: WebviewWindow,
    cat: State<'_, SharedCatalog>,
    id: String,
    owner: String,
    identity: Option<String>,
) -> Result<Asset, AppError> {
    let owner = reader_owner(&window, &owner);
    let asset = cat
        .restore_reader_file(&id, &owner, identity.as_deref())
        .await?;
    check_owner_window(&window, &cat, &asset, &owner)?;
    Ok(asset)
}

#[tauri::command]
pub(crate) async fn remember_reader_file(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<String, AppError> {
    Ok(cat.remember_reader_file(&id).await?)
}

#[tauri::command]
pub(crate) fn retain_reader_file(
    window: WebviewWindow,
    cat: State<'_, SharedCatalog>,
    id: String,
    owner: String,
) {
    cat.retain_external_view(&id, &reader_owner(&window, &owner));
}

#[tauri::command]
pub(crate) fn release_reader_file(
    window: WebviewWindow,
    cat: State<'_, SharedCatalog>,
    id: String,
    owner: String,
) {
    cat.release_external_view(&id, &reader_owner(&window, &owner));
}

#[tauri::command]
pub(crate) async fn open_reader_default(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let path = cat.validated_reader_path(&id).await?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(command_error)
}

#[tauri::command]
pub(crate) async fn reader_audio_artwork(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<u8>, AppError> {
    Ok(cat.reader_audio_artwork(&id).await?)
}
