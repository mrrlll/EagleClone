use crate::*;

#[tauri::command]
pub(crate) async fn annotation_layers(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    offset: i64,
) -> Result<catalog::annotations::AnnotationPage, AppError> {
    Ok(cat.annotation_layers(&asset_id, offset).await?)
}
#[tauri::command]
pub(crate) async fn annotation_layer(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    id: String,
) -> Result<catalog::annotations::AnnotationLayer, AppError> {
    Ok(cat.annotation_layer(&asset_id, &id).await?)
}
#[tauri::command]
pub(crate) async fn save_annotation_layer(
    cat: State<'_, SharedCatalog>,
    layer: catalog::annotations::AnnotationLayer,
    accept_source_change: bool,
) -> Result<catalog::annotations::AnnotationLayer, AppError> {
    Ok(cat
        .save_annotation_layer(layer, accept_source_change)
        .await?)
}
#[tauri::command]
pub(crate) async fn delete_annotation_layer(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    id: String,
    revision: u32,
) -> Result<(), AppError> {
    Ok(cat
        .delete_annotation_layer(&asset_id, &id, revision)
        .await?)
}
