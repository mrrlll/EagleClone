use anyhow::{ensure, Result};
use catalog::{
    capture::{ClipboardDraft, SavedCapture},
    Catalog,
};
use std::{
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

struct Draft {
    info: ClipboardDraft,
    png: Arc<Vec<u8>>,
    created: Instant,
}
static DRAFT: tokio::sync::Mutex<Option<Draft>> = tokio::sync::Mutex::const_new(None);
pub async fn destination(app: tauri::AppHandle, filename: String) -> Result<Option<String>> {
    ensure!(
        filename.len() <= 120
            && Path::new(&filename).file_name().and_then(|s| s.to_str()) == Some(filename.as_str()),
        "保存名が不正です"
    );
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let (Some(root), Some(_)) = (
        std::env::var_os("EAGLECLONE_TEST_DATA_DIR"),
        std::env::var_os("EAGLECLONE_TEST_CLIPBOARD_PNG")
            .or_else(|| std::env::var_os("EAGLECLONE_TEST_SCREENSHOT_PNG")),
    ) {
        use std::io::Read;
        let root = std::path::PathBuf::from(root).canonicalize()?;
        let mut bytes = vec![];
        std::fs::File::open(root.join("clipboard-save-choice.txt"))?
            .take(128 * 1024 + 1)
            .read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= 128 * 1024, "Test dialog choice too large");
        let text = std::str::from_utf8(&bytes)?;
        let choice = if text.is_empty() {
            None
        } else {
            Some(text.to_string())
        };
        if let Some(path) = &choice {
            let parent = Path::new(path)
                .parent()
                .ok_or_else(|| anyhow::anyhow!("Invalid test destination"))?
                .canonicalize()?;
            ensure!(
                parent.starts_with(
                    root.parent()
                        .ok_or_else(|| anyhow::anyhow!("Invalid test root"))?
                ),
                "Test destination must stay inside the isolated run"
            );
        }
        return Ok(choice);
    }
    use tauri_plugin_dialog::DialogExt;
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("収集画像をPNGで保存")
            .set_file_name(filename)
            .add_filter("PNG画像", &["png"])
            .blocking_save_file()
    })
    .await?;
    picked
        .map(|path| {
            path.into_path()
                .map(|p| p.to_string_lossy().into())
                .map_err(Into::into)
        })
        .transpose()
}
pub async fn prepare(cat: &Catalog) -> Result<ClipboardDraft> {
    let mut draft = DRAFT.lock().await;
    *draft = None;
    let png = cat.read_capture_image(read_clipboard).await?;
    let info = catalog::capture::clipboard_draft(&png)?;
    *draft = Some(Draft {
        info: info.clone(),
        png: Arc::new(png),
        created: Instant::now(),
    });
    let id = info.id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(300)).await;
        discard(&id).await;
    });
    Ok(info)
}
fn read_clipboard() -> Result<Vec<u8>> {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let (Some(root), Some(fixture)) = (
        std::env::var_os("EAGLECLONE_TEST_DATA_DIR"),
        std::env::var_os("EAGLECLONE_TEST_CLIPBOARD_PNG"),
    ) {
        use std::io::Read;
        let root = std::path::PathBuf::from(root).canonicalize()?;
        let fixture = std::path::PathBuf::from(fixture).canonicalize()?;
        ensure!(
            fixture.starts_with(root),
            "Clipboard fixture must stay inside the isolated library"
        );
        let mut bytes = vec![];
        std::fs::File::open(fixture)?
            .take(128 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)?;
        let image =
            catalog::capture::decode_clipboard(&bytes, catalog::capture::ClipboardFormat::Png)?;
        return catalog::capture::encode_png(&image);
    }
    catalog::capture::clipboard_png()
}
pub async fn discard(id: &str) {
    let mut draft = DRAFT.lock().await;
    if draft.as_ref().is_some_and(|d| d.info.id == id) {
        *draft = None;
    }
}
pub async fn save(cat: &Catalog, id: &str, path: &Path) -> Result<SavedCapture> {
    let mut draft = DRAFT.lock().await;
    let current = draft.as_ref().filter(|d| d.info.id == id).ok_or_else(|| {
        anyhow::anyhow!("貼り付け内容が更新されています。もう一度画像を貼り付けてください")
    })?;
    ensure!(
        current.created.elapsed() <= Duration::from_secs(300),
        "貼り付けの有効期限が切れました。もう一度画像を貼り付けてください"
    );
    let saved = cat.save_capture_png(path, current.png.clone()).await?;
    *draft = None;
    Ok(saved)
}
