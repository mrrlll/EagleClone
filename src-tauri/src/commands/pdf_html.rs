use crate::{command_error, AppError, SharedCatalog};
use anyhow::{ensure, Context, Result};
use std::{
    collections::HashMap,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

struct Export {
    file: NamedTempFile,
    destination: PathBuf,
}

impl Export {
    fn new(destination: PathBuf) -> Result<Self> {
        ensure!(
            destination
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("html"))
                && !destination
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .contains(':'),
            "保存先の拡張子は .html にしてください"
        );
        let parent = destination.parent().context("保存先が見つかりません")?;
        Ok(Self {
            file: NamedTempFile::new_in(parent).context("一時ファイルを作成できません")?,
            destination,
        })
    }

    fn finish(mut self) -> Result<String> {
        self.file.flush()?;
        self.file
            .persist(&self.destination)
            .context("HTMLを保存できません")?;
        Ok(self.destination.to_string_lossy().into_owned())
    }
}

// Only the native dialog chooses a path. Each pane streams one page at a time
// to a temporary file beside the destination. Dropping it cancels the export.
#[derive(Default)]
pub(crate) struct HtmlExports(Mutex<HashMap<(String, String), Export>>);

impl HtmlExports {
    pub(crate) fn discard_window(&self, label: &str) {
        if let Ok(mut exports) = self.0.lock() {
            exports.retain(|(owner, _), _| owner != label);
        }
    }
}

fn choose_file(app: AppHandle, source: &Path) -> Result<Option<PathBuf>> {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let (Some(root), Some(_)) = (
        std::env::var_os("EAGLECLONE_TEST_DATA_DIR"),
        std::env::var_os("EAGLECLONE_TEST_PDF_HTML"),
    ) {
        return Ok(Some(PathBuf::from(root).join("export.html")));
    }
    let name = source.with_extension("html");
    let chosen = app
        .dialog()
        .file()
        .set_title("PDFをHTMLでエクスポート")
        .set_file_name(
            name.file_name()
                .context("PDF名が不正です")?
                .to_string_lossy(),
        )
        .add_filter("HTML", &["html"])
        .blocking_save_file();
    Ok(match chosen {
        Some(file) => Some(file.into_path()?),
        None => None,
    })
}

#[tauri::command]
pub(crate) async fn begin_pdf_html_export(
    window: WebviewWindow,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
) -> Result<Option<String>, AppError> {
    let source = cat.validated_source(&asset_id).await?;
    tokio::task::spawn_blocking(move || -> Result<Option<String>> {
        ensure!(
            source
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")),
            "PDFを選択してください"
        );
        let Some(dest) = choose_file(window.app_handle().clone(), &source)? else {
            return Ok(None);
        };
        let export = Export::new(dest)?;
        let id = export
            .file
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let state = window.state::<Arc<HtmlExports>>();
        let mut exports = state
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("保存中のデータを取得できません"))?;
        ensure!(
            window.get_webview_window(window.label()).is_some(),
            "ウィンドウが閉じられました"
        );
        exports.insert((window.label().into(), id.clone()), export);
        Ok(Some(id))
    })
    .await
    .map_err(command_error)?
    .map_err(command_error)
}

#[tauri::command]
pub(crate) async fn append_pdf_html(
    window: WebviewWindow,
    id: String,
    chunk: String,
) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || -> Result<()> {
        let state = window.state::<Arc<HtmlExports>>();
        let mut exports = state
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("保存中のデータを取得できません"))?;
        let export = exports
            .get_mut(&(window.label().into(), id))
            .context("書き出しが終了しました")?;
        export
            .file
            .write_all(chunk.as_bytes())
            .context("HTMLを書き込めません")
    })
    .await
    .map_err(command_error)?
    .map_err(command_error)
}

#[tauri::command]
pub(crate) async fn finish_pdf_html_export(
    window: WebviewWindow,
    id: String,
    save: bool,
) -> Result<Option<String>, AppError> {
    tokio::task::spawn_blocking(move || -> Result<Option<String>> {
        let state = window.state::<Arc<HtmlExports>>();
        let export = state
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("保存中のデータを取得できません"))?
            .remove(&(window.label().into(), id))
            .context("書き出しが終了しました")?;
        if save {
            Ok(Some(export.finish()?))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(command_error)?
    .map_err(command_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_preserves_existing_file_and_only_html_can_be_written() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("資料.html");
        std::fs::write(&path, "old")?;
        assert!(Export::new(path.with_extension("pdf")).is_err());
        let mut partial = Export::new(path.clone())?;
        partial.file.write_all(b"partial")?;
        drop(partial);
        assert_eq!(std::fs::read_to_string(&path)?, "old");
        let mut export = Export::new(path.clone())?;
        export.file.write_all("本文".as_bytes())?;
        export.finish()?;
        assert_eq!(std::fs::read_to_string(path)?, "本文");
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }
    #[cfg(windows)]
    #[test]
    fn failed_replace_preserves_previous_contents() -> Result<()> {
        use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt};

        let dir = tempfile::tempdir()?;
        let path = dir.path().join("previous.html");
        std::fs::write(&path, "old")?;
        let lock = OpenOptions::new().read(true).share_mode(0).open(&path)?;
        let mut export = Export::new(path.clone())?;
        export.file.write_all(b"new")?;
        assert!(export.finish().is_err());
        drop(lock);

        assert_eq!(std::fs::read_to_string(path)?, "old");
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }
}
