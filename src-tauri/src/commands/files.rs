use crate::*;

/// Renames a real folder, then lets the library follow it (as for a folder
/// renamed in Explorer) before returning, so the lists show the new paths.
#[tauri::command]
pub(crate) async fn rename_folder(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    path: String,
    name: String,
) -> Result<String, AppError> {
    let renamed = cat.rename_folder(path.clone(), name).await?;
    if renamed == path {
        return Ok(renamed);
    }
    let id = jobs.submit(JobRequest::Changes {
        paths: vec![path, renamed.clone()],
    })?;
    // Large folders keep following in the background after this.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while std::time::Instant::now() < deadline {
        let done = jobs
            .list()
            .into_iter()
            .find(|job| job.id == id)
            .is_none_or(|job| job.state.terminal());
        if done {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    Ok(renamed)
}
#[tauri::command]
pub(crate) async fn selection_paths(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<String, AppError> {
    Ok(cat.selection_paths(selection).await?)
}
#[tauri::command]
pub(crate) async fn write_file_clipboard(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    selection: Option<Selection>,
    folder: Option<String>,
    cut: bool,
) -> Result<catalog::file_clipboard::FileClipboard, AppError> {
    let paths = if let Some(folder) = folder {
        let folder = cat.validated_folder(folder).await?;
        vec![folder.to_string_lossy().into_owned()]
    } else if let Some(selection) = selection {
        cat.selection_paths(selection)
            .await?
            .lines()
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
            .collect()
    } else {
        Vec::new()
    };
    let shell: Vec<_> = paths.iter().map(|path| shell_path(path)).collect();
    let owner = window.hwnd().map_err(command_error)?.0 as usize;
    let sequence =
        tokio::task::spawn_blocking(move || catalog::file_clipboard::write(owner, &shell, cut))
            .await
            .map_err(command_error)??;
    Ok(catalog::file_clipboard::FileClipboard {
        paths,
        cut,
        image: false,
        sequence,
    })
}
#[tauri::command]
pub(crate) async fn read_file_clipboard() -> Result<catalog::file_clipboard::FileClipboard, AppError>
{
    Ok(tokio::task::spawn_blocking(catalog::file_clipboard::read)
        .await
        .map_err(command_error)??)
}
#[tauri::command]
pub(crate) fn file_clipboard_sequence() -> u32 {
    catalog::file_clipboard::sequence()
}
#[tauri::command]
pub(crate) async fn begin_pdf_copy(
    clipboard: State<'_, Arc<catalog::file_clipboard::PdfClipboard>>,
) -> Result<u32, AppError> {
    let clipboard = clipboard.inner().clone();
    // Publishing can send a window message to the previous clipboard owner.
    // Do not block the UI thread waiting for the publication's request lock.
    Ok(tokio::task::spawn_blocking(move || clipboard.begin())
        .await
        .map_err(command_error)??)
}
#[tauri::command]
pub(crate) async fn copy_pdf_text_if_current(
    window: tauri::WebviewWindow,
    clipboard: State<'_, Arc<catalog::file_clipboard::PdfClipboard>>,
    request: u32,
    text: String,
) -> Result<bool, AppError> {
    let owner = window.hwnd().map_err(command_error)?.0 as usize;
    let clipboard = clipboard.inner().clone();
    Ok(
        tokio::task::spawn_blocking(move || clipboard.write_text_if_current(owner, request, &text))
            .await
            .map_err(command_error)??,
    )
}
#[tauri::command]
pub(crate) async fn clear_file_cut(
    window: tauri::WebviewWindow,
    sequence: u32,
) -> Result<(), AppError> {
    let owner = window.hwnd().map_err(command_error)?.0 as usize;
    Ok(
        tokio::task::spawn_blocking(move || catalog::file_clipboard::clear_cut(owner, sequence))
            .await
            .map_err(command_error)??,
    )
}
#[tauri::command]
pub(crate) async fn undo_file_paste(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Result<(), AppError> {
    let paths = cat.undo_paste(&id).await?;
    jobs.submit(JobRequest::Changes { paths })?;
    Ok(())
}
#[tauri::command]
pub(crate) async fn paste_registered_files(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    paths: Vec<String>,
    collection_id: Option<String>,
) -> Result<(), AppError> {
    let (asset_ids, paths) = cat.clipboard_membership(paths).await?;
    if let Some(id) = collection_id.as_ref().filter(|_| !asset_ids.is_empty()) {
        cat.assign_collection(id.clone(), asset_ids, false).await?;
    }
    if !paths.is_empty() {
        let request = match collection_id {
            Some(collection_id) => JobRequest::RegisterToCollection {
                paths,
                collection_id,
            },
            None => JobRequest::Register { paths },
        };
        jobs.submit(request)?;
    }
    Ok(())
}
/// Paths as Explorer and other apps expect them (no `\?\` prefix).
pub(crate) fn shell_path(path: &str) -> std::path::PathBuf {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}").into();
    }
    path.strip_prefix(r"\\?\").unwrap_or(path).into()
}
/// Hands the selected files to the OS as a file drag, so they can be dropped
/// into Explorer, a browser, an editor and so on. Runs while the mouse button
/// is still held; the drop target decides whether it copies or links.
#[tauri::command]
pub(crate) async fn start_file_drag(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    primary: String,
) -> Result<usize, AppError> {
    let paths: Vec<std::path::PathBuf> = cat
        .selection_paths(selection)
        .await?
        .split("\r\n")
        .filter(|p| !p.is_empty())
        .map(shell_path)
        .filter(|p| p.is_file())
        .collect();
    if paths.is_empty() {
        return Err(command_error(anyhow::anyhow!(
            "ドラッグできるファイルがありません（元のファイルが見つかりません）"
        )));
    }
    let count = paths.len();
    // Tests never start a real OS drag: it would drop wherever the actual
    // mouse cursor is. They read the paths that would have been dragged.
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let Some(dir) = std::env::var_os("EAGLECLONE_TEST_DATA_DIR") {
        use std::io::Write;
        use tauri::Emitter;
        // One drag per line, paths separated by tabs.
        let line: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into()).collect();
        let mut log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::path::Path::new(&dir).join("file-drags.log"))
            .map_err(command_error)?;
        writeln!(log, "{}", line.join("\t")).map_err(command_error)?;
        let _ = window.emit("file-drag-end", true);
        return Ok(count);
    }
    let thumbnail = cat
        .asset(&primary)
        .await
        .ok()
        .and_then(|a| a.thumbnail)
        .filter(|t| std::path::Path::new(t).is_file());
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            use tauri::Emitter;
            let image = match thumbnail {
                Some(t) => drag::Image::File(t.into()),
                None => drag::Image::Raw(vec![]),
            };
            let done = target.clone();
            let started = drag::start_drag(
                &target,
                drag::DragItem::Files(paths),
                image,
                move |result, _| {
                    let _ = done.emit("file-drag-end", matches!(result, drag::DragResult::Dropped));
                },
                drag::Options::default(),
            );
            if let Err(error) = started {
                let _ = target.emit("file-drag-end", false);
                eprintln!("ファイルのドラッグを開始できません: {error}");
            }
        })
        .map_err(command_error)?;
    Ok(count)
}
#[tauri::command]
pub(crate) async fn open_folder(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<(), AppError> {
    let path = cat.validated_folder(path).await?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(command_error)
}
