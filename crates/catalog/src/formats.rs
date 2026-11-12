use anyhow::{ensure, Context, Result};
use std::{
    fs::File,
    path::Path,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub(crate) fn external(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "pdf" | "psd" | "avif"))
}
pub(crate) struct Rendered {
    pub width: i64,
    pub height: i64,
    pub pages: Option<u32>,
}
pub(crate) fn raster(
    source: &Path,
    held: File,
    target: &Path,
    edge: u32,
    page: u32,
    cancel: Option<&AtomicBool>,
) -> Result<Rendered> {
    ensure!(
        !cancel.is_some_and(|c| c.load(Ordering::Relaxed)),
        "画像処理をキャンセルしました"
    );
    ensure!(
        held.metadata()?.len() <= 512 * 1024 * 1024,
        "この形式は512MiB以下のファイルに対応しています"
    );
    // External decoders reopen the path. The read-only handle denies rename and
    // writes until the decoder finishes, just as the existing video pipeline.
    let _held = held;
    let extension = source
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension == "pdf" {
        return pdf(source, target, edge, page, cancel);
    }
    ensure!(page == 0, "この画像にはページがありません");
    let demuxer = match extension.as_str() {
        "psd" => "psd_pipe",
        "avif" => "mov",
        _ => anyhow::bail!("この形式には対応していません"),
    };
    let info = crate::video::information(&crate::video::run(
        Command::new(crate::video::tool("ffprobe")?)
            .args([
                "-v",
                "error",
                "-threads",
                "1",
                "-protocol_whitelist",
                "file",
                "-f",
                demuxer,
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,codec_name",
                "-of",
                "json",
                "-i",
            ])
            .arg(source),
        Duration::from_secs(15),
        cancel,
        1024 * 1024,
    )?)?;
    let scale = format!(
        "scale={}:{}:force_original_aspect_ratio=decrease",
        info.width.min(edge as i64),
        info.height.min(edge as i64)
    );
    let bytes = crate::video::run(
        Command::new(crate::video::tool("ffmpeg")?)
            .args([
                "-v",
                "error",
                "-nostdin",
                "-threads",
                "1",
                "-protocol_whitelist",
                "file",
                "-f",
                demuxer,
                "-i",
            ])
            .arg(source)
            .args([
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                "1",
                "-vf",
                &scale,
                "-threads",
                "1",
                "-f",
                "image2pipe",
                "-c:v",
                "png",
                "-pix_fmt",
                "rgba",
                "pipe:1",
            ]),
        Duration::from_secs(45),
        cancel,
        128 * 1024 * 1024,
    )?;
    publish_png(target, &bytes, edge)?;
    Ok(Rendered {
        width: info.width,
        height: info.height,
        pages: None,
    })
}

fn publish_png(target: &Path, bytes: &[u8], edge: u32) -> Result<()> {
    use image::ImageDecoder;
    let decoder = image::codecs::png::PngDecoder::new(std::io::Cursor::new(bytes))?;
    let (w, h) = decoder.dimensions();
    ensure!(
        w > 0 && h > 0 && w <= edge && h <= edge,
        "生成した画像の寸法が不正です"
    );
    let temporary = target.with_extension("partial.png");
    std::fs::write(&temporary, bytes)?;
    if let Err(e) = std::fs::rename(&temporary, target) {
        let _ = std::fs::remove_file(temporary);
        return Err(e.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Catalog;

    #[tokio::test]
    async fn ico_psd_and_avif_index_and_preview_originals_unchanged() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let ico = dir.path().join("アイコン.ico");
        image::RgbaImage::from_pixel(32, 32, image::Rgba([30, 90, 180, 180])).save(&ico)?;
        let psd = dir.path().join("合成画像.psd");
        let mut bytes = b"8BPS\0\x01\0\0\0\0\0\0\0\x03".to_vec();
        bytes.extend(12u32.to_be_bytes());
        bytes.extend(16u32.to_be_bytes());
        bytes.extend([0, 8, 0, 3]); // 8-bit RGB
        bytes.extend([0; 12]); // no color data, resources, or layer/mask data
        bytes.extend([0; 2]); // uncompressed composite planes
        for value in [180, 70, 25] {
            bytes.extend(vec![value; 16 * 12]);
        }
        std::fs::write(&psd, &bytes)?;
        let png = dir.path().join("input.png");
        image::RgbImage::from_pixel(16, 12, image::Rgb([40, 160, 100])).save(&png)?;
        let avif = dir.path().join("透明でない画像.avif");
        crate::video::run(
            Command::new(crate::video::tool("ffmpeg")?)
                .args(["-v", "error", "-nostdin", "-i"])
                .arg(&png)
                .args([
                    "-frames:v",
                    "1",
                    "-c:v",
                    "libaom-av1",
                    "-cpu-used",
                    "8",
                    "-threads",
                    "1",
                    "-f",
                    "avif",
                ])
                .arg(&avif),
            Duration::from_secs(30),
            None,
            1024 * 1024,
        )?;
        let cat = Catalog::open(&dir.path().join("library")).await?;
        for source in [&ico, &psd, &avif] {
            let original = std::fs::read(source)?;
            cat.register(vec![source.to_string_lossy().into()]).await?;
            let path = std::fs::canonicalize(source)?
                .to_string_lossy()
                .into_owned();
            let id: String = sqlx::query_scalar("SELECT id FROM assets WHERE path=?")
                .bind(path)
                .fetch_one(&cat.db)
                .await?;
            let info = cat.preview_info(&id, true).await?;
            assert!(info.width > 0 && info.height > 0);
            let response = cat.read_media(&id, true, None).await?;
            assert_eq!(response.content_type, "image/png");
            let decoded = image::load_from_memory(&response.data)?;
            assert_eq!(
                (decoded.width(), decoded.height()),
                (info.width, info.height)
            );
            assert_eq!(std::fs::read(source)?, original);
        }
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn pdf_two_pages_are_distinct_bounded_and_keep_metadata() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("二ページ.pdf");
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Resources << >> /Contents 5 0 R >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Resources << >> /Contents 6 0 R >>".into(),
            pdf_stream("0.9 0.2 0.1 rg 0 0 160 120 re f"),
            pdf_stream("0.1 0.3 0.9 rg 0 0 100 200 re f"),
        ];
        let mut original = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, object) in objects.iter().enumerate() {
            offsets.push(original.len());
            original.extend(format!("{} 0 obj\n{}\nendobj\n", i + 1, object).as_bytes());
        }
        let start = original.len();
        original.extend(b"xref\n0 7\n0000000000 65535 f \n");
        for offset in offsets {
            original.extend(format!("{offset:010} 00000 n \n").as_bytes());
        }
        original.extend(
            format!("trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n").as_bytes(),
        );
        std::fs::write(&source, &original)?;
        let cat = Catalog::open(&dir.path().join("library")).await?;
        cat.register(vec![source.to_string_lossy().into()]).await?;
        let asset = cat.query("二ページ".into(), 0, None).await?.items.remove(0);
        assert!(asset.thumbnail.is_some());
        cat.update(
            asset.id.clone(),
            asset.name.clone(),
            "資料".into(),
            "保持するメモ".into(),
            4,
        )
        .await?;
        let first = cat.preview_page_info(&asset.id, true, 0).await?;
        let second = cat.preview_page_info(&asset.id, true, 1).await?;
        assert_eq!(first.page_count, Some(2));
        assert_eq!(second.page_count, Some(2));
        assert_ne!(first.version, second.version);
        assert!(first.width > first.height && second.width < second.height);
        let a = cat
            .read_media_page_request(&asset.id, true, None, false, 0)
            .await?;
        let b = cat
            .read_media_page_request(&asset.id, true, None, false, 1)
            .await?;
        assert_ne!(a.data, b.data);
        assert_eq!(image::load_from_memory(&b.data)?.width(), second.width);
        assert!(cat.preview_page_info(&asset.id, true, 2).await.is_err());
        assert!(cat.annotation_layers(&asset.id, 0).await.is_err());
        assert_eq!(cat.asset(&asset.id).await?.tags, "資料");
        assert_eq!(std::fs::read(&source)?, original);
        Ok(())
    }
    #[cfg(windows)]
    fn pdf_stream(data: &str) -> String {
        format!("<< /Length {} >>\nstream\n{}\nendstream", data.len(), data)
    }
}

#[cfg(not(windows))]
fn pdf(_: &Path, _: &Path, _: u32, _: u32, _: Option<&AtomicBool>) -> Result<Rendered> {
    anyhow::bail!("PDF表示はWindowsで利用できます")
}

#[cfg(windows)]
fn pdf(
    source: &Path,
    target: &Path,
    edge: u32,
    index: u32,
    cancel: Option<&AtomicBool>,
) -> Result<Rendered> {
    use windows::{
        core::HSTRING,
        Data::Pdf::{PdfDocument, PdfPageRenderOptions},
        Storage::{
            StorageFile,
            Streams::{DataReader, InMemoryRandomAccessStream},
        },
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };
    // This runs only in a blocking worker, independent of Tauri's UI apartment.
    unsafe {
        RoInitialize(RO_INIT_MULTITHREADED)?;
    }
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                RoUninitialize();
            }
        }
    }
    let _apartment = Apartment;
    // StorageFile rejects the verbatim drive prefix returned by canonicalize.
    // Keep UTF-16 intact when removing that syntax for the WinRT API.
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = source.as_os_str().encode_wide().collect();
    let winrt_path = if wide.starts_with(&[92, 92, 63, 92]) {
        &wide[4..]
    } else {
        &wide
    };
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from_wide(winrt_path))?.join()?;
    let document = PdfDocument::LoadFromFileAsync(&file)?
        .join()
        .context("PDFを読めません。破損またはパスワード保護を確認してください")?;
    let count = document.PageCount()?;
    ensure!(index < count, "PDFのページが範囲外です");
    let page = document.GetPage(index)?;
    struct Page(windows::Data::Pdf::PdfPage);
    impl Drop for Page {
        fn drop(&mut self) {
            let _ = self.0.Close();
        }
    }
    let page = Page(page);
    let size = page.0.Size()?;
    ensure!(
        size.Width.is_finite() && size.Height.is_finite() && size.Width > 0. && size.Height > 0.,
        "PDFの寸法が不正です"
    );
    if !target.exists() {
        ensure!(
            !cancel.is_some_and(|c| c.load(Ordering::Relaxed)),
            "画像処理をキャンセルしました"
        );
        let scale = (edge as f32 / size.Width.max(size.Height)).min(2.0);
        let options = PdfPageRenderOptions::new()?;
        options.SetDestinationWidth((size.Width * scale).round().max(1.) as u32)?;
        options.SetDestinationHeight((size.Height * scale).round().max(1.) as u32)?;
        let stream = InMemoryRandomAccessStream::new()?;
        page.0
            .RenderWithOptionsToStreamAsync(&stream, &options)?
            .join()?;
        ensure!(
            !cancel.is_some_and(|c| c.load(Ordering::Relaxed)),
            "画像処理をキャンセルしました"
        );
        let length = stream.Size()?;
        ensure!(length <= 128 * 1024 * 1024, "PDFの描画結果が大きすぎます");
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        let loaded = reader.LoadAsync(length as u32)?.join()?;
        ensure!(
            u64::from(loaded) == length,
            "PDFの描画結果を最後まで読めません"
        );
        let mut bytes = vec![0; length as usize];
        reader.ReadBytes(&mut bytes)?;
        publish_png(target, &bytes, edge)?;
    }
    Ok(Rendered {
        width: size.Width.round() as i64,
        height: size.Height.round() as i64,
        pages: Some(count),
    })
}
