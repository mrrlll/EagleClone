use anyhow::{ensure, Result};
use catalog::{
    capture::SavedCapture,
    screenshot::{CaptureRect, ScreenDraft},
    Catalog,
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
struct Draft {
    id: String,
    png: Arc<Vec<u8>>,
    preview: PathBuf,
    created: Instant,
}
static SCREEN: tokio::sync::Mutex<Option<Draft>> = tokio::sync::Mutex::const_new(None);
pub async fn prepare(cat: &Catalog, window: tauri::WebviewWindow) -> Result<ScreenDraft> {
    let mut state = SCREEN.lock().await;
    if let Some(old) = state.take() {
        let _ = tokio::fs::remove_file(old.preview).await;
    }
    let hidden = window.clone();
    let captured = cat
        .read_capture_image(move || {
            // Keep the app visible while waiting for a shared processing slot.
            hidden.hide()?;
            std::thread::sleep(Duration::from_millis(180));
            read_desktop()
        })
        .await;
    // Restore the app even when the OS refuses capture.
    let shown = window.show();
    let _ = window.set_focus();
    let png = Arc::new(captured?);
    shown?;
    let info = catalog::capture::clipboard_draft(&png)?;
    let preview_source = png.clone();
    let preview_png = cat
        .read_capture_image(move || catalog::screenshot::preview_png(&preview_source))
        .await?;
    let directory = cat.directory.join("capture-previews");
    tokio::fs::create_dir_all(&directory).await?;
    // Previous-process previews are disposable. Limit cleanup to our UUID names.
    let mut entries = tokio::fs::read_dir(&directory).await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        if path.extension().is_some_and(|s| s == "png")
            && path
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.parse::<catalog::screenshot::PreviewId>().is_ok())
        {
            let _ = tokio::fs::remove_file(path).await;
        }
    }
    let preview = directory.join(format!("{}.png", info.id));
    tokio::fs::write(&preview, preview_png).await?;
    let result = ScreenDraft {
        id: info.id.clone(),
        width: info.width,
        height: info.height,
        preview_path: preview.to_string_lossy().into(),
    };
    *state = Some(Draft {
        id: info.id.clone(),
        png,
        preview,
        created: Instant::now(),
    });
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(300)).await;
        discard(&info.id).await;
    });
    Ok(result)
}
fn read_desktop() -> Result<Vec<u8>> {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let (Some(root), Some(fixture)) = (
        std::env::var_os("EAGLECLONE_TEST_DATA_DIR"),
        std::env::var_os("EAGLECLONE_TEST_SCREENSHOT_PNG"),
    ) {
        use std::io::Read;
        let root = PathBuf::from(root).canonicalize()?;
        let fixture = PathBuf::from(fixture).canonicalize()?;
        ensure!(
            fixture.starts_with(root),
            "Screenshot fixture must stay inside isolated library"
        );
        let mut png = vec![];
        std::fs::File::open(fixture)?
            .take(128 * 1024 * 1024 + 1)
            .read_to_end(&mut png)?;
        let image =
            catalog::capture::decode_clipboard(&png, catalog::capture::ClipboardFormat::Png)?;
        return catalog::capture::encode_png(&image);
    }
    catalog::screenshot::desktop_png()
}
pub async fn discard(id: &str) {
    let mut state = SCREEN.lock().await;
    if state.as_ref().is_some_and(|d| d.id == id) {
        if let Some(old) = state.take() {
            let _ = tokio::fs::remove_file(old.preview).await;
        }
    }
}
pub async fn save(cat: &Catalog, id: &str, rect: CaptureRect, path: &Path) -> Result<SavedCapture> {
    let mut state = SCREEN.lock().await;
    let draft = state
        .as_ref()
        .filter(|d| d.id == id)
        .ok_or_else(|| anyhow::anyhow!("撮影画像が更新されています。撮り直してください"))?;
    ensure!(
        draft.created.elapsed() <= Duration::from_secs(300),
        "撮影画像の有効期限が切れました。撮り直してください"
    );
    let source = draft.png.clone();
    let cropped = cat
        .read_capture_image(move || catalog::screenshot::crop_png(&source, rect))
        .await?;
    let saved = cat.save_capture_png(path, Arc::new(cropped)).await?;
    if let Some(old) = state.take() {
        let _ = tokio::fs::remove_file(old.preview).await;
    }
    Ok(saved)
}
