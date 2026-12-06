use crate::*;

#[tauri::command]
pub(crate) async fn freeze_range(
    cat: State<'_, SharedCatalog>,
    request: SearchRequest,
    anchor_id: String,
    target_id: String,
    add_to: Option<Selection>,
) -> Result<Selection, AppError> {
    let result = Ok(cat
        .freeze_range(request, anchor_id, target_id, add_to)
        .await?);
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
        if let Some(delay) = std::env::var("EAGLECLONE_TEST_RANGE_DELAY_MS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
        {
            tokio::time::sleep(std::time::Duration::from_millis(delay.min(2000))).await;
        }
    }
    result
}
#[tauri::command]
pub(crate) async fn selection_summary(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<SelectionSummary, AppError> {
    Ok(cat.selection_summary(&selection).await?)
}
#[tauri::command]
pub(crate) async fn selection_formats(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<String>, AppError> {
    Ok(cat.selection_formats(&selection).await?)
}
#[tauri::command]
pub(crate) async fn selection_info(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<catalog::selection::SelectionInfo, AppError> {
    Ok(cat.selection_info(&selection).await?)
}
#[tauri::command]
pub(crate) async fn selection_format_ids(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    format: String,
) -> Result<Vec<String>, AppError> {
    Ok(cat.selection_format_ids(&selection, &format).await?)
}
#[tauri::command]
pub(crate) async fn selection_viewer_ids(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<String>, AppError> {
    Ok(cat.selection_viewer_ids(&selection).await?)
}
#[tauri::command]
pub(crate) async fn set_selection_tag(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    tag: String,
    add: bool,
) -> Result<Vec<String>, AppError> {
    Ok(cat.set_selection_tag(&selection, &tag, add).await?)
}
#[tauri::command]
pub(crate) async fn selection_preview(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<catalog::Asset>, AppError> {
    Ok(cat.selection_preview(selection).await?)
}
#[tauri::command]
pub(crate) async fn rate_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    rating: i32,
) -> Result<Vec<Vec<String>>, AppError> {
    Ok(cat.rate_selection(selection, rating).await?)
}
#[tauri::command]
pub(crate) async fn undo_rating(
    cat: State<'_, SharedCatalog>,
    expected: i32,
    previous: Vec<Vec<String>>,
) -> Result<u32, AppError> {
    Ok(cat.undo_rating(expected, previous).await?)
}
#[tauri::command]
pub(crate) async fn update_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    patch: MetadataPatch,
) -> Result<u32, AppError> {
    Ok(cat.update_selection(selection, patch).await?)
}
#[tauri::command]
pub(crate) async fn trash_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<String>, AppError> {
    Ok(cat.trash_selection(selection).await?)
}
#[tauri::command]
pub(crate) async fn restore_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<u32, AppError> {
    Ok(cat.restore_selection(selection).await?)
}
#[tauri::command]
pub(crate) async fn purge_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<u32, AppError> {
    Ok(cat.purge_selection(selection).await?)
}
#[tauri::command]
pub(crate) async fn empty_trash(cat: State<'_, SharedCatalog>) -> Result<u32, AppError> {
    Ok(cat.empty_trash().await?)
}
#[tauri::command]
pub(crate) async fn rename_tag(
    cat: State<'_, SharedCatalog>,
    from: String,
    to: String,
) -> Result<u32, AppError> {
    Ok(cat.rename_tag(from, to).await?)
}
#[tauri::command]
pub(crate) async fn delete_tag(
    cat: State<'_, SharedCatalog>,
    name: String,
) -> Result<u32, AppError> {
    Ok(cat.delete_tag(name).await?)
}
#[tauri::command]
pub(crate) async fn assign_selection(
    cat: State<'_, SharedCatalog>,
    id: String,
    selection: Selection,
    remove: bool,
) -> Result<u32, AppError> {
    Ok(cat.assign_selection(id, selection, remove).await?)
}
#[tauri::command]
pub(crate) async fn leave_inbox(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<u32, AppError> {
    Ok(cat.leave_inbox(selection).await?)
}
#[tauri::command]
pub(crate) async fn font_info(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::fonts::FontInfo, AppError> {
    Ok(cat.font_info(&id).await?)
}
#[tauri::command]
pub(crate) async fn audio_info(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::audio::AudioInfo, AppError> {
    Ok(cat.audio_info(&id).await?)
}
#[tauri::command]
pub(crate) async fn audio_waveform(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<u8>, AppError> {
    Ok(cat.audio_waveform(&id).await?)
}
#[tauri::command]
pub(crate) async fn create_subfolder(
    cat: State<'_, SharedCatalog>,
    parent: String,
    name: String,
    unique_name: Option<bool>,
) -> Result<catalog::navigation::FolderEntry, AppError> {
    Ok(cat
        .create_subfolder_with_numbering(parent, name, unique_name.unwrap_or(false))
        .await?)
}
