use crate::*;

#[tauri::command]
pub(crate) async fn execute_operation(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Result<OperationPlan, AppError> {
    let plan = cat.execute_operation(&id).await?;
    let paths = if plan.kind == "move" || plan.kind == "copy" {
        cat.move_change_paths(&id).await?
    } else {
        plan.items.iter().filter_map(|i| i.target.clone()).collect()
    };
    jobs.submit(JobRequest::Changes { paths })?;
    Ok(plan)
}
#[tauri::command]
pub(crate) async fn cancel_operation(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    Ok(cat.cancel_operation(&id).await?)
}
#[tauri::command]
pub(crate) async fn pending_operations(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<OperationPlan>, AppError> {
    Ok(cat.pending_operations().await?)
}
