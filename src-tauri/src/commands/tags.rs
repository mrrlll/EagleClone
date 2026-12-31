use crate::*;

#[tauri::command]
pub(crate) async fn save_tag_group(
    cat: State<'_, SharedCatalog>,
    group: TagGroup,
) -> Result<TagGroup, AppError> {
    Ok(cat.save_tag_group(group).await?)
}
#[tauri::command]
pub(crate) async fn reorder_tag_groups(
    cat: State<'_, SharedCatalog>,
    ids: Vec<String>,
) -> Result<(), AppError> {
    Ok(cat.reorder_tag_groups(ids).await?)
}
#[tauri::command]
pub(crate) async fn tag_favorites(cat: State<'_, SharedCatalog>) -> Result<Vec<String>, AppError> {
    Ok(cat.tag_favorites().await?)
}
#[tauri::command]
pub(crate) async fn set_tag_favorite(
    cat: State<'_, SharedCatalog>,
    tags: Vec<String>,
    favorite: bool,
) -> Result<(), AppError> {
    Ok(cat.set_tag_favorite(tags, favorite).await?)
}
#[tauri::command]
pub(crate) async fn delete_tag_group(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    Ok(cat.delete_tag_group(id).await?)
}
#[tauri::command]
pub(crate) async fn assign_tag_group(
    cat: State<'_, SharedCatalog>,
    id: String,
    tags: Vec<String>,
    remove: bool,
) -> Result<(), AppError> {
    Ok(cat.assign_tag_group(id, tags, remove).await?)
}
#[tauri::command]
pub(crate) async fn read_text_file(
    cat: State<'_, SharedCatalog>,
    id: String,
    identity: Option<String>,
) -> Result<catalog::text_files::TextFile, AppError> {
    Ok(cat.read_tracked_text(&id, identity.as_deref()).await?)
}
