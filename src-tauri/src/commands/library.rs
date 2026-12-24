use crate::*;

#[tauri::command]
pub(crate) async fn list_folders(
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<Vec<catalog::navigation::FolderEntry>, AppError> {
    Ok(cat.folders(path).await?)
}
#[tauri::command]
pub(crate) async fn list_tags(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<catalog::navigation::TagEntry>, AppError> {
    Ok(cat.tags().await?)
}
#[tauri::command]
pub(crate) async fn navigation_folders(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<String>, AppError> {
    Ok(cat.navigation_folders().await?)
}
#[tauri::command]
pub(crate) async fn related_tags(
    cat: State<'_, SharedCatalog>,
    tags: Vec<String>,
) -> Result<Vec<String>, AppError> {
    Ok(cat.related_tags(tags, 12).await?)
}
#[tauri::command]
pub(crate) async fn preview_info(
    cat: State<'_, SharedCatalog>,
    id: String,
    animate: bool,
    page: Option<u32>,
) -> Result<catalog::preview::PreviewInfo, AppError> {
    Ok(cat
        .preview_page_info(&id, animate, page.unwrap_or(0))
        .await?)
}
#[tauri::command]
pub(crate) async fn open_asset(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    id: String,
    reveal: bool,
) -> Result<(), AppError> {
    let path = cat.validated_source(&id).await?;
    if reveal {
        app.opener().reveal_item_in_dir(path).map_err(command_error)
    } else {
        if catalog::documents::is_html(&path) {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
            let dialog = app.dialog().message("既定のアプリで開きます。EagleClone の通信とファイルの制限は適用されません。")
                .title("HTML を既定のアプリで開く").buttons(MessageDialogButtons::OkCancel);
            if !tokio::task::spawn_blocking(move || dialog.blocking_show()).await.map_err(command_error)? {
                return Ok(());
            }
        }
        app.opener()
            .open_path(path.to_string_lossy().to_string(), None::<&str>)
            .map_err(command_error)?;
        Ok(cat.mark_used(&id).await?)
    }
}
#[tauri::command]
pub(crate) async fn mark_used(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    Ok(cat.mark_used(&id).await?)
}
#[tauri::command]
pub(crate) async fn tag_groups(cat: State<'_, SharedCatalog>) -> Result<Vec<TagGroup>, AppError> {
    Ok(cat.tag_groups().await?)
}
