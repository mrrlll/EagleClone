use crate::{command_error, AppError, SharedCatalog};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, write::EncoderWriter};
use std::{
    collections::HashMap,
    io::{BufWriter, Cursor, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager, State, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

mod webp;

struct Export {
    file: NamedTempFile,
    destination: PathBuf,
    png: Vec<u8>,
    encoding: bool,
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
            png: Vec::new(),
            encoding: false,
        })
    }

    fn finish(mut self) -> Result<String> {
        ensure!(
            self.png.is_empty() && !self.encoding,
            "ページ画像が未完了です"
        );
        self.file.flush()?;
        self.file
            .persist(&self.destination)
            .context("HTMLを保存できません")?;
        Ok(self.destination.to_string_lossy().into_owned())
    }

    fn receive_image(&mut self, bytes: &[u8], last: bool) -> Result<()> {
        ensure!(!self.encoding, "ページ画像を圧縮しています");
        let required = self.png.len() + bytes.len();
        ensure!(required <= MAX_PNG, "ページ画像が大きすぎます");
        if required > self.png.capacity() {
            let capacity = required.max(self.png.capacity() * 2).min(MAX_PNG);
            self.png.try_reserve_exact(capacity - self.png.len())?;
        }
        self.png.extend_from_slice(bytes);
        self.encoding = last;
        Ok(())
    }
}

const IMAGE_CHUNK: usize = 1024 * 1024;
// PNG can be slightly larger than raw pixels for noisy pages.
const MAX_PNG: usize = 34 * 1024 * 1024;
static ENCODER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[derive(Clone, Copy)]
enum ImageMode {
    Compact,
    Fast,
}

fn read_png(bytes: &[u8]) -> Result<(png::Info<'static>, Vec<u8>)> {
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info()?;
    let info = reader.info();
    ensure!(
        info.width <= 8192 && info.height <= 8192
            // The existing renderer rounds each side up to a whole pixel.
            && u64::from(info.width) * u64::from(info.height) <= 8_020_000
            && info.bit_depth == png::BitDepth::Eight
            && matches!(info.color_type, png::ColorType::Rgb | png::ColorType::Rgba)
            && !info.interlaced
            && info.trns.is_none()
            && info.animation_control.is_none(),
        "再圧縮に未対応のPNGです"
    );
    let mut pixels = vec![0; reader.output_buffer_size().context("画像が大きすぎます")?];
    reader.next_frame(&mut pixels)?;
    reader.finish()?;
    Ok((reader.info().clone(), pixels))
}

fn optimize_png(original: &[u8], mode: ImageMode) -> Result<(&'static str, Vec<u8>)> {
    let (info, pixels) = read_png(original)?;
    match mode {
        ImageMode::Compact => {
            // WebP defaults to sRGB. Preserve an explicit ICC profile byte for
            // byte and keep PNG if its other color metadata cannot be mapped.
            ensure!(
                info.coding_independent_code_points.is_none()
                    && info.mastering_display_color_volume.is_none()
                    && info.content_light_level.is_none()
                    && info.exif_metadata.is_none()
                    && (info.icc_profile.is_some()
                        || info.srgb.is_some()
                        || (info.gama_chunk.is_none() && info.chrm_chunk.is_none())),
                "色空間を保持できません"
            );
            let alpha = info.color_type == png::ColorType::Rgba;
            let encoded = webp::encode(
                &pixels,
                info.width,
                info.height,
                alpha,
                info.icc_profile.as_deref(),
            )?;
            ensure!(encoded.len() < original.len(), "PNGの方が小さい画像です");
            let mut decoder = image_webp::WebPDecoder::new(Cursor::new(&encoded))?;
            ensure!(
                !decoder.is_lossy()
                    && decoder.dimensions() == (info.width, info.height)
                    && decoder.icc_profile()?.as_deref() == info.icc_profile.as_deref(),
                "画像の属性が一致しません"
            );
            let mut decoded =
                vec![0; decoder.output_buffer_size().context("画像が大きすぎます")?];
            decoder.read_image(&mut decoded)?;
            // libwebp can omit the alpha channel when the page is fully opaque.
            let identical = if alpha && !decoder.has_alpha() {
                pixels
                    .chunks_exact(4)
                    .zip(decoded.chunks_exact(3))
                    .all(|(rgba, rgb)| rgba[3] == 255 && &rgba[..3] == rgb)
            } else {
                decoder.has_alpha() == alpha && decoded == pixels
            };
            ensure!(identical, "画像の画素が一致しません");
            Ok(("webp", encoded))
        }
        ImageMode::Fast => {
            let mut encoded = Vec::new();
            let mut header = info.clone();
            // The decoder reports the original chunks separately from the
            // source values used by the encoder.
            header.source_gamma = info.gama_chunk;
            header.source_chromaticities = info.chrm_chunk;
            let mut encoder = png::Encoder::with_info(&mut encoded, header)?;
            encoder.set_deflate_compression(png::DeflateCompression::Level(3));
            let mut writer = encoder.write_header()?;
            writer.write_image_data(&pixels)?;
            writer.finish()?;
            ensure!(
                encoded.len() < original.len(),
                "元のPNGの方が小さい画像です"
            );
            let (check, decoded) = read_png(&encoded)?;
            ensure!(
                decoded == pixels
                    && (check.width, check.height, check.color_type)
                        == (info.width, info.height, info.color_type)
                    && check.icc_profile == info.icc_profile
                    && check.srgb == info.srgb
                    && check.gama_chunk == info.gama_chunk
                    && check.chrm_chunk == info.chrm_chunk
                    && check.coding_independent_code_points == info.coding_independent_code_points
                    && check.mastering_display_color_volume == info.mastering_display_color_volume
                    && check.content_light_level == info.content_light_level
                    && check.exif_metadata == info.exif_metadata,
                "再圧縮したPNGが元の画像と一致しません"
            );
            Ok(("png", encoded))
        }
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

// Binary IPC keeps the incoming page at its original PNG size. Only the
// selected image is converted to base64, directly into the temporary HTML.
#[tauri::command]
pub(crate) async fn append_pdf_html_image(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<(), AppError> {
    let parse = || -> Result<_> {
        let id = request
            .headers()
            .get("x-pdf-export-id")
            .context("書き出しIDがありません")?
            .to_str()?;
        let mode = match request.headers().get("x-pdf-image").map(|v| v.as_bytes()) {
            Some(b"chunk") => None,
            Some(b"compact") => Some(ImageMode::Compact),
            Some(b"fast") => Some(ImageMode::Fast),
            _ => anyhow::bail!("画像の書き出し形式が不正です"),
        };
        let InvokeBody::Raw(bytes) = request.body() else {
            anyhow::bail!("ページ画像がありません");
        };
        ensure!(
            !bytes.is_empty() && bytes.len() <= IMAGE_CHUNK,
            "画像チャンクが不正です"
        );
        Ok(((window.label().to_owned(), id.to_owned()), mode, bytes))
    };
    let (key, mode, bytes) = parse().map_err(command_error)?;
    let state = window.state::<Arc<HtmlExports>>();
    {
        let mut exports = state
            .0
            .lock()
            .map_err(|_| command_error(anyhow::anyhow!("保存中のデータを取得できません")))?;
        let export = exports
            .get_mut(&key)
            .context("書き出しが終了しました")
            .map_err(command_error)?;
        export
            .receive_image(bytes, mode.is_some())
            .map_err(command_error)?;
    }
    let Some(mode) = mode else { return Ok(()) };
    let permit = ENCODER.acquire().await.map_err(command_error)?;
    let exports = Arc::clone(&state);
    tokio::task::spawn_blocking(move || -> Result<()> {
        let _permit = permit;
        let original = {
            let mut active = exports
                .0
                .lock()
                .map_err(|_| anyhow::anyhow!("保存中のデータを取得できません"))?;
            let export = active.get_mut(&key).context("書き出しが終了しました")?;
            std::mem::take(&mut export.png)
        };
        let optimized = optimize_png(&original, mode);
        let (format, image) = match &optimized {
            Ok((format, bytes)) => (*format, bytes.as_slice()),
            Err(_) => ("png", original.as_slice()),
        };
        let mut active = exports
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("保存中のデータを取得できません"))?;
        let export = active.get_mut(&key).context("書き出しが終了しました")?;
        write!(export.file, "data:image/{format};base64,")?;
        // Encode in blocks to avoid retaining another full-sized image buffer.
        let mut buffered = BufWriter::with_capacity(64 * 1024, &mut export.file);
        {
            let mut base64 = EncoderWriter::new(&mut buffered, &STANDARD);
            base64.write_all(image)?;
            base64.finish()?;
        }
        buffered.flush()?;
        export.encoding = false;
        Ok(())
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

    fn rgba_png(gamma: Option<f32>) -> Result<(Vec<u8>, Vec<u8>)> {
        let pixels: Vec<_> = (0..128 * 64)
            .flat_map(|i| [30, 80, 190, (i % 256) as u8])
            .collect();
        let mut input = Vec::new();
        let mut encoder = png::Encoder::new(&mut input, 128, 64);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_compression(png::Compression::NoCompression);
        if let Some(gamma) = gamma {
            encoder.set_source_gamma(png::ScaledFloat::new(gamma));
        }
        let mut writer = encoder.write_header()?;
        writer.write_image_data(&pixels)?;
        writer.finish()?;
        Ok((input, pixels))
    }

    #[test]
    fn both_modes_preserve_rgba_including_rgb_under_transparent_pixels() -> Result<()> {
        let (input, pixels) = rgba_png(None)?;
        let (format, webp) = optimize_png(&input, ImageMode::Compact)?;
        assert_eq!(format, "webp");
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(webp))?;
        let mut rgba = vec![0; pixels.len()];
        decoder.read_image(&mut rgba)?;
        assert_eq!(rgba, pixels);
        let (format, png) = optimize_png(&input, ImageMode::Fast)?;
        assert_eq!(format, "png");
        assert_eq!(read_png(&png)?.1, pixels);
        Ok(())
    }

    #[test]
    fn non_srgb_png_uses_original_for_webp_and_keeps_gamma_in_fast_mode() -> Result<()> {
        let (input, _) = rgba_png(Some(0.75))?;
        assert!(optimize_png(&input, ImageMode::Compact).is_err());
        let (_, png) = optimize_png(&input, ImageMode::Fast)?;
        assert_eq!(read_png(&png)?.0.gama_chunk, read_png(&input)?.0.gama_chunk);
        Ok(())
    }

    #[test]
    fn webp_container_copies_icc_profile_bytes() -> Result<()> {
        let (input, pixels) = rgba_png(None)?;
        let (info, _) = read_png(&input)?;
        let profile = b"test profile payload";
        let encoded = webp::encode(&pixels, info.width, info.height, true, Some(profile))?;
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(encoded))?;
        assert_eq!(decoder.icc_profile()?.as_deref(), Some(profile.as_slice()));
        let mut rgba = vec![0; pixels.len()];
        decoder.read_image(&mut rgba)?;
        assert_eq!(rgba, pixels);
        Ok(())
    }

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
