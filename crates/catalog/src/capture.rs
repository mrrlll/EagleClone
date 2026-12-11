//! Explicit clipboard capture and restartable publication of newly created images.
//! Neither clipboard reads nor recovery ever delete/overwrite a destination.
use crate::{storage, Catalog};
use anyhow::{ensure, Context, Result};
use image::{DynamicImage, ImageDecoder, ImageEncoder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{BufReader, Cursor, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: usize = 128 * 1024 * 1024;
const MAX_PIXELS: u64 = 32_000_000;
#[derive(Clone, Copy)]
pub enum ClipboardFormat {
    Png,
    Dib,
    Jpeg,
}
// image 0.25.10's headerless BMP path skips 12 extra mask bytes for
// V4/V5 BI_BITFIELDS, although those masks are embedded in the header.
// Supply an explicit BITMAPFILEHEADER/data offset without copying the DIB.
struct DibReader<'a> {
    header: [u8; 14],
    body: &'a [u8],
    position: u64,
}
impl<'a> DibReader<'a> {
    fn new(body: &'a [u8]) -> Result<Self> {
        ensure!(body.len() >= 12, "DIBヘッダーが途中で切れています");
        let size = u32::from_le_bytes(body[..4].try_into()?) as usize;
        ensure!(
            [12, 40, 52, 56, 108, 124].contains(&size) && body.len() >= size,
            "未対応または不正なDIBヘッダーです"
        );
        let (bits, colors, masks, entry) = if size == 12 {
            let bits = u16::from_le_bytes(body[10..12].try_into()?);
            (bits, if bits <= 8 { 1usize << bits } else { 0 }, 0, 3)
        } else {
            let bits = u16::from_le_bytes(body[14..16].try_into()?);
            let compression = u32::from_le_bytes(body[16..20].try_into()?);
            let used = u32::from_le_bytes(body[32..36].try_into()?) as usize;
            ensure!(used <= 65_536, "DIBのパレットが大きすぎます");
            if size >= 108 {
                let space = u32::from_le_bytes(body[56..60].try_into()?);
                ensure!(
                    ![0x4c494e4b, 0x4d424544].contains(&space),
                    "プロファイル付きDIBはPNG形式でコピーしてください"
                );
            }
            (
                bits,
                if used > 0 {
                    used
                } else if bits <= 8 {
                    1usize << bits
                } else {
                    0
                },
                if size == 40 && compression == 3 {
                    12
                } else {
                    0
                },
                4,
            )
        };
        ensure!(
            [1, 2, 4, 8, 16, 24, 32].contains(&bits),
            "DIBの画素形式が不正です"
        );
        let offset = size + masks + colors * entry;
        ensure!(
            offset <= body.len(),
            "DIBのパレットまたはビットマスクが途中で切れています"
        );
        let mut header = [0u8; 14];
        header[..2].copy_from_slice(b"BM");
        header[2..6].copy_from_slice(&((body.len() + 14) as u32).to_le_bytes());
        header[10..14].copy_from_slice(&((offset + 14) as u32).to_le_bytes());
        Ok(Self {
            header,
            body,
            position: 0,
        })
    }
}
impl Read for DibReader<'_> {
    fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
        let source = if self.position < 14 {
            &self.header[self.position as usize..]
        } else {
            self.body
                .get((self.position - 14) as usize..)
                .unwrap_or_default()
        };
        let count = source.len().min(output.len());
        output[..count].copy_from_slice(&source[..count]);
        self.position += count as u64;
        Ok(count)
    }
}
impl Seek for DibReader<'_> {
    fn seek(&mut self, from: SeekFrom) -> std::io::Result<u64> {
        let position = match from {
            SeekFrom::Start(n) => i128::from(n),
            SeekFrom::Current(n) => i128::from(self.position) + i128::from(n),
            SeekFrom::End(n) => (self.body.len() + 14) as i128 + i128::from(n),
        };
        self.position =
            u64::try_from(position).map_err(|_| std::io::Error::other("DIBの位置が不正です"))?;
        Ok(self.position)
    }
}
pub fn decode_clipboard(bytes: &[u8], format: ClipboardFormat) -> Result<DynamicImage> {
    ensure!(
        bytes.len() <= MAX_BYTES,
        "クリップボード画像は128MiBまでです"
    );
    let mut decoder: Box<dyn ImageDecoder> = match format {
        ClipboardFormat::Png => Box::new(image::codecs::png::PngDecoder::new(Cursor::new(bytes))?),
        ClipboardFormat::Jpeg => {
            Box::new(image::codecs::jpeg::JpegDecoder::new(Cursor::new(bytes))?)
        }
        ClipboardFormat::Dib => Box::new(image::codecs::bmp::BmpDecoder::new(BufReader::new(
            DibReader::new(bytes)?,
        ))?),
    };
    let (width, height) = decoder.dimensions();
    ensure!(
        width > 0 && height > 0 && u64::from(width) * u64::from(height) <= MAX_PIXELS,
        "クリップボード画像は3200万画素までです"
    );
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(MAX_BYTES as u64);
    decoder.set_limits(limits)?;
    Ok(DynamicImage::from_decoder(decoder)?)
}
pub fn encode_png(image: &DynamicImage) -> Result<Vec<u8>> {
    ensure!(
        u64::from(image.width()) * u64::from(image.height()) <= MAX_PIXELS,
        "画像が大きすぎます"
    );
    // A bounded writer prevents high-entropy/16-bit images from growing the
    // encoded result beyond the transport/storage limit.
    struct Bounded(Vec<u8>);
    impl Write for Bounded {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if bytes.len() > MAX_BYTES.saturating_sub(self.0.len()) {
                return Err(std::io::Error::other("PNGが128MiBを超えています"));
            }
            self.0.extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let rgba = image.to_rgba8();
    let mut output = Bounded(vec![]);
    image::codecs::png::PngEncoder::new(&mut output).write_image(
        rgba.as_raw(),
        rgba.width(),
        rgba.height(),
        image::ExtendedColorType::Rgba8,
    )?;
    Ok(output.0)
}
#[cfg(windows)]
pub fn clipboard_png() -> Result<Vec<u8>> {
    use windows_sys::Win32::{
        Foundation::HGLOBAL,
        System::{DataExchange::*, Memory::*},
    };
    struct Clipboard;
    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }
    struct Locked(HGLOBAL);
    impl Drop for Locked {
        fn drop(&mut self) {
            unsafe {
                GlobalUnlock(self.0);
            }
        }
    }
    let mut opened = false;
    for _ in 0..20 {
        if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
            opened = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    ensure!(
        opened,
        "クリップボードを使用中です。少し待って貼り付け直してください"
    );
    let guard = Clipboard;
    let png_name: Vec<u16> = "PNG\0".encode_utf16().collect();
    let png = unsafe { RegisterClipboardFormatW(png_name.as_ptr()) };
    let formats = [
        (png, ClipboardFormat::Png),
        (17, ClipboardFormat::Dib),
        (8, ClipboardFormat::Dib),
    ];
    let mut copied = None;
    for (format, kind) in formats {
        if format == 0 || unsafe { IsClipboardFormatAvailable(format) } == 0 {
            continue;
        }
        let handle = unsafe { GetClipboardData(format) } as HGLOBAL;
        ensure!(!handle.is_null(), "クリップボード画像を読み取れません");
        let length = unsafe { GlobalSize(handle) };
        ensure!(
            length > 0 && length <= MAX_BYTES,
            "クリップボード画像が空か128MiBを超えています"
        );
        let pointer = unsafe { GlobalLock(handle) } as *const u8;
        ensure!(!pointer.is_null(), "クリップボード画像をロックできません");
        let locked = Locked(handle);
        // Only copy while the clipboard/handle are locked; decode afterwards.
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) }.to_vec();
        drop(locked);
        copied = Some((bytes, kind));
        break;
    }
    drop(guard);
    let (bytes, format) = copied
        .context("クリップボードに画像がありません。画像をコピーしてから貼り付けてください")?;
    encode_png(&decode_clipboard(&bytes, format)?)
}
/// Puts `text` on the clipboard (as Unicode text).
#[cfg(windows)]
pub fn set_clipboard_text(text: &str) -> Result<()> {
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        System::{DataExchange::*, Memory::*},
    };
    const CF_UNICODETEXT: u32 = 13;
    struct Clipboard;
    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let mut opened = false;
    for _ in 0..20 {
        if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
            opened = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    ensure!(
        opened,
        "クリップボードを使用中です。少し待ってやり直してください"
    );
    let _guard = Clipboard;
    unsafe {
        ensure!(EmptyClipboard() != 0, "クリップボードを空にできません");
        let handle = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2);
        ensure!(
            !handle.is_null(),
            "クリップボード用のメモリを確保できません"
        );
        let pointer = GlobalLock(handle) as *mut u16;
        if pointer.is_null() {
            GlobalFree(handle);
            anyhow::bail!("クリップボード用のメモリをロックできません");
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), pointer, wide.len());
        GlobalUnlock(handle);
        // The clipboard owns the memory once it takes it.
        if SetClipboardData(CF_UNICODETEXT, handle as _).is_null() {
            GlobalFree(handle);
            anyhow::bail!("クリップボードに書き込めません");
        }
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn set_clipboard_text(_text: &str) -> Result<()> {
    anyhow::bail!("Windowsのクリップボードが必要です")
}
#[cfg(not(windows))]
pub fn clipboard_png() -> Result<Vec<u8>> {
    anyhow::bail!("Windowsのクリップボードが必要です")
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
    destination: String,
    sha256: String,
    identity: Option<String>,
    bytes: u64,
    #[serde(default)]
    atomic_publish: bool,
    #[serde(default)]
    prefer_source: bool,
}
#[derive(Debug, Serialize, ts_rs::TS)]
pub struct SavedCapture {
    pub id: String,
    pub path: String,
}
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct ClipboardDraft {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub bytes: f64,
}
pub fn clipboard_draft(png: &[u8]) -> Result<ClipboardDraft> {
    let decoder = image::codecs::png::PngDecoder::new(Cursor::new(png))?;
    let (width, height) = decoder.dimensions();
    Ok(ClipboardDraft {
        id: uuid::Uuid::new_v4().to_string(),
        width,
        height,
        bytes: png.len() as f64,
    })
}
#[derive(Default, Serialize, ts_rs::TS)]
pub struct CaptureRecovery {
    pub paths: Vec<String>,
    pub warnings: Vec<String>,
}
#[derive(Serialize, ts_rs::TS)]
pub struct PendingCapture {
    pub key: String,
    pub destination: Option<String>,
    pub staging_path: Option<String>,
    pub confirm_legacy: bool,
    pub error: Option<String>,
}
async fn load_receipt(path: &Path) -> Result<Receipt> {
    let metadata = tokio::fs::symlink_metadata(path).await?;
    ensure!(
        metadata.is_file() && !metadata.file_type().is_symlink() && metadata.len() <= 128 * 1024,
        "収集記録が不正です"
    );
    use tokio::io::AsyncReadExt;
    let mut bytes = vec![];
    tokio::fs::File::open(path)
        .await?
        .take(128 * 1024 + 1)
        .read_to_end(&mut bytes)
        .await?;
    ensure!(bytes.len() <= 128 * 1024, "収集記録が大きすぎます");
    let receipt: Receipt = serde_json::from_slice(&bytes)?;
    let id = uuid::Uuid::parse_str(&receipt.id)?.to_string();
    ensure!(
        path.file_stem().and_then(|s| s.to_str()) == Some(id.as_str()),
        "収集記録のIDが不正です"
    );
    ensure!(
        receipt.bytes <= MAX_BYTES as u64
            && receipt.sha256.len() == 64
            && receipt.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
        "収集記録が不正です"
    );
    Ok(receipt)
}
fn destination(directory: &Path, raw: &Path) -> Result<PathBuf> {
    ensure!(raw.is_absolute(), "保存先を絶対パスで指定してください");
    ensure!(
        raw.extension().is_some_and(|e| ["png", "jpg", "jpeg"]
            .iter()
            .any(|ext| e.eq_ignore_ascii_case(ext))),
        "PNGまたはJPEGの保存先を指定してください"
    );
    let parent = raw.parent().context("保存先が不正です")?.canonicalize()?;
    ensure!(
        !parent.starts_with(directory) && !storage::is_recycle_path(&parent),
        "アプリ管理フォルダやごみ箱には保存できません"
    );
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        ensure!(
            matches!(parent.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)|Prefix::VerbatimDisk(_))),
            "内蔵ドライブの保存先を指定してください"
        );
    }
    let name = raw
        .file_name()
        .and_then(|name| name.to_str())
        .context("ファイル名を指定してください")?;
    crate::naming::validate_filename(name)?;
    Ok(parent.join(name))
}
fn staged(path: &Path, id: &str) -> PathBuf {
    path.parent()
        .unwrap()
        .join(format!(".eagleclone-{id}.png.partial"))
}
fn write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new().create_new(true).write(true).open(path)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if result.is_err() {
        let _ = std::fs::remove_file(path);
    }
    Ok(result?)
}
fn publish_image(stage: &Path, destination: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
        let from: Vec<u16> = stage.as_os_str().encode_wide().chain([0]).collect();
        let to: Vec<u16> = destination.as_os_str().encode_wide().chain([0]).collect();
        // Same-directory rename consumes the staging name atomically. Deliberately
        // omit REPLACE_EXISTING and COPY_ALLOWED: an unrelated file is never replaced.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    {
        std::fs::hard_link(stage, destination)?;
        std::fs::remove_file(stage)?;
    }
    Ok(())
}
fn hash_file(file: &mut File) -> Result<String> {
    let mut digest = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    let mut length = 0;
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        length += count;
        ensure!(length <= MAX_BYTES, "保存画像が大きすぎます");
        digest.update(&buffer[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
impl Catalog {
    fn capture_record_path(&self, key: &str) -> Result<PathBuf> {
        ensure!(
            !key.is_empty()
                && key.len() <= 240
                && !key
                    .chars()
                    .any(|c| c.is_control() || ['/', '\\', ':'].contains(&c)),
            "収集記録名が不正です"
        );
        let filename = format!("{key}.json");
        ensure!(
            Path::new(&filename).components().count() == 1
                && Path::new(&filename).file_name().and_then(|s| s.to_str())
                    == Some(filename.as_str()),
            "収集記録名が不正です"
        );
        Ok(self.directory.join("capture-inbox").join(filename))
    }
    pub async fn pending_capture_records(&self) -> Result<Vec<PendingCapture>> {
        let _gate = self.capture_gate.lock().await;
        let mut result = vec![];
        let mut entries = match tokio::fs::read_dir(self.directory.join("capture-inbox")).await {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(result),
            Err(e) => return Err(e.into()),
        };
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.extension().is_none_or(|s| s != "json") {
                continue;
            }
            if result.len() >= 64 {
                break;
            }
            let key = path.file_stem().unwrap().to_string_lossy().into_owned();
            match load_receipt(&path).await {
                Ok(receipt) => {
                    let target = destination(&self.directory, Path::new(&receipt.destination));
                    let (staging_path, error) = match &target {
                        Ok(target) => {
                            let stage = staged(target, &receipt.id);
                            (stage.exists().then(|| stage.to_string_lossy().into()), None)
                        }
                        Err(error) => (None, Some(format!("{error:#}"))),
                    };
                    let confirm_legacy =
                        !receipt.atomic_publish && target.is_ok_and(|p| !p.exists());
                    result.push(PendingCapture {
                        key,
                        destination: Some(receipt.destination),
                        staging_path,
                        confirm_legacy,
                        error,
                    });
                }
                Err(error) => result.push(PendingCapture {
                    key,
                    destination: None,
                    staging_path: None,
                    confirm_legacy: false,
                    error: Some(format!("{error:#}")),
                }),
            }
        }
        result.sort_by(|a, b| a.key.cmp(&b.key));
        Ok(result)
    }
    pub async fn retry_capture_record(
        &self,
        key: &str,
        confirm_legacy: bool,
    ) -> Result<SavedCapture> {
        let _gate = self.capture_gate.lock().await;
        let path = self.capture_record_path(key)?;
        let receipt = load_receipt(&path).await?;
        self.finish_capture(&path, receipt, confirm_legacy).await
    }
    pub async fn forget_capture_record(&self, key: &str) -> Result<()> {
        let _gate = self.capture_gate.lock().await;
        // Forget only the plan: a staging PNG may be its only remaining copy.
        tokio::fs::remove_file(self.capture_record_path(key)?).await?;
        Ok(())
    }
    pub async fn read_capture_image(
        &self,
        provider: impl FnOnce() -> Result<Vec<u8>> + Send + 'static,
    ) -> Result<Vec<u8>> {
        let permit = self
            .render_queue
            .acquire(self.directory.join(".clipboard-read"), true, None)
            .await
            .context("画像処理を開始できません")?;
        tokio::task::spawn_blocking(move || {
            let _held = permit;
            provider()
        })
        .await?
    }
    pub async fn save_capture_png(
        &self,
        target: &Path,
        png: std::sync::Arc<Vec<u8>>,
    ) -> Result<SavedCapture> {
        ensure!(
            target
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("png")),
            "PNGの保存先を指定してください"
        );
        let _gate = self.capture_gate.lock().await;
        let image = self.validate_capture(png, ClipboardFormat::Png).await?;
        let target = destination(&self.directory, target)?;
        self.register_capture(target, image, false).await
    }

    async fn validate_capture(
        &self,
        bytes: std::sync::Arc<Vec<u8>>,
        format: ClipboardFormat,
    ) -> Result<std::sync::Arc<Vec<u8>>> {
        ensure!(bytes.len() <= MAX_BYTES, "画像が大きすぎます");
        let permit = self
            .render_queue
            .acquire(self.directory.join(".capture-validation"), true, None)
            .await
            .context("画像処理を開始できません")?;
        tokio::task::spawn_blocking(move || {
            let _held = permit;
            drop(decode_clipboard(&bytes, format)?);
            Ok(bytes)
        })
        .await?
    }

    pub async fn save_pdf_image(
        &self,
        folder: PathBuf,
        stem: String,
        bytes: Vec<u8>,
        jpeg: bool,
        register: bool,
    ) -> Result<SavedCapture> {
        let format = if jpeg {
            ClipboardFormat::Jpeg
        } else {
            ClipboardFormat::Png
        };
        let extension = if jpeg { ".jpg" } else { ".png" };
        let bytes = self
            .validate_capture(std::sync::Arc::new(bytes), format)
            .await?;
        let _gate = self.capture_gate.lock().await;
        for number in 1.. {
            let name = crate::naming::bounded_filename(&stem, extension, number);
            let target = destination(&self.directory, &folder.join(name))?;
            if target.exists() {
                continue;
            }
            if register {
                return self.register_capture(target, bytes, true).await;
            }
            let stage = staged(&target, &uuid::Uuid::new_v4().to_string());
            let bytes = bytes.clone();
            let output = tokio::task::spawn_blocking(move || {
                write_new(&stage, &bytes)?;
                let result = publish_image(&stage, &target);
                let _ = std::fs::remove_file(stage);
                result.map(|()| target)
            })
            .await?;
            match output {
                Ok(path) => {
                    return Ok(SavedCapture {
                        id: String::new(),
                        path: path.to_string_lossy().into(),
                    })
                }
                Err(error)
                    if error
                        .downcast_ref::<std::io::Error>()
                        .is_some_and(|io| io.kind() == std::io::ErrorKind::AlreadyExists) =>
                {
                    continue
                }
                Err(error) => return Err(error),
            }
        }
        unreachable!()
    }

    async fn register_capture(
        &self,
        target: PathBuf,
        image: std::sync::Arc<Vec<u8>>,
        prefer_source: bool,
    ) -> Result<SavedCapture> {
        ensure!(
            !target.exists(),
            "同名のファイルが存在します。別の保存名を選んでください"
        );
        let inbox = self.directory.join("capture-inbox");
        tokio::fs::create_dir_all(&inbox).await?;
        ensure!(
            std::fs::read_dir(&inbox)?
                .filter_map(|e| e.ok())
                .filter(|e| e.path().extension().is_some_and(|s| s == "json"))
                .take(64)
                .count()
                < 64,
            "未完了の収集が多いため、先に取り込みを再試行してください"
        );
        let id = uuid::Uuid::new_v4().to_string();
        let stage = staged(&target, &id);
        let staging = stage.clone();
        let receipt = tokio::task::spawn_blocking(move || -> Result<Receipt> {
            write_new(&staging, &image)?;
            Ok(Receipt {
                id: id.clone(),
                destination: target.to_string_lossy().into(),
                sha256: format!("{:x}", Sha256::digest(image.as_slice())),
                identity: storage::identity(&staging),
                bytes: image.len() as u64,
                atomic_publish: true,
                prefer_source,
            })
        })
        .await??;
        let journal = inbox.join(format!("{}.json", receipt.id));
        let temporary = inbox.join(format!("{}.tmp", receipt.id));
        // Complete the plan before publishing a destination. A failed journal
        // write leaves only our staging file; it never exposes a partial PNG.
        if let Err(error) = write_new(&temporary, &serde_json::to_vec(&receipt)?)
            .and_then(|_| std::fs::hard_link(&temporary, &journal).map_err(Into::into))
        {
            let _ = std::fs::remove_file(&temporary);
            let _ = std::fs::remove_file(&stage);
            return Err(error);
        }
        let _ = std::fs::remove_file(temporary);
        self.finish_capture(&journal, receipt, false)
            .await
            .map_err(|error| crate::error::AppError::new(
                crate::error::ErrorCode::OperationFailed,
                format!("収集の登録が未完了です。「画像を貼り付け」の取り込み再試行で復旧できます: {error:#}"),
            ).into())
    }
    async fn finish_capture(
        &self,
        journal: &Path,
        receipt: Receipt,
        confirm_legacy: bool,
    ) -> Result<SavedCapture> {
        let id = uuid::Uuid::parse_str(&receipt.id)?.to_string();
        ensure!(
            journal.file_stem().and_then(|s| s.to_str()) == Some(id.as_str()),
            "収集記録のIDが不正です"
        );
        let raw_target = Path::new(&receipt.destination);
        let target = match destination(&self.directory, raw_target) {
            Ok(path) => path,
            Err(error) => {
                #[cfg(windows)]
                {
                    if raw_target.is_absolute() && raw_target.parent().is_some_and(|p| !p.exists())
                    {
                        let found = storage::resolve_identity(
                            raw_target,
                            receipt
                                .identity
                                .as_deref()
                                .context("保存画像のFile IDがありません")?,
                        )?
                        .context("保存画像が見つかりません")?;
                        let stage_name = format!(".eagleclone-{id}.png.partial");
                        let relocated = if found.path.file_name().and_then(|s| s.to_str())
                            == Some(stage_name.as_str())
                        {
                            found
                                .path
                                .parent()
                                .unwrap()
                                .join(raw_target.file_name().context("保存名が不正です")?)
                        } else {
                            found.path
                        };
                        destination(&self.directory, &relocated)?
                    } else {
                        return Err(error);
                    }
                }
                #[cfg(not(windows))]
                {
                    return Err(error);
                }
            }
        };
        let stage = staged(&target, &id);
        ensure!(
            receipt.bytes <= MAX_BYTES as u64 && receipt.sha256.len() == 64,
            "収集記録が不正です"
        );
        let expected = receipt.identity.clone();
        let hash = receipt.sha256.clone();
        let size = receipt.bytes;
        let next = target.clone();
        let original = stage.clone();
        let atomic_publish = receipt.atomic_publish;
        let (held, target) = tokio::task::spawn_blocking(move || -> Result<(File, PathBuf)> {
            let mut next = next;
            if !next.exists() && !original.exists() {
                #[cfg(windows)]
                {
                    let resolved = storage::resolve_identity(
                        &next,
                        expected
                            .as_deref()
                            .context("保存画像のFile IDがありません")?,
                    )?
                    .context("保存画像が見つかりません")?;
                    next = resolved.path;
                    ensure!(
                        !storage::is_recycle_path(&next),
                        "ごみ箱から復元してから再試行してください"
                    );
                }
            }
            let verify = |path: &Path| -> Result<File> {
                let mut file = crate::video::open_source(path)?;
                #[cfg(windows)]
                ensure!(
                    expected.is_some() && storage::identity_file(&file) == expected,
                    "保存先が別のファイルに置き換わりました。上書きはしません"
                );
                #[cfg(not(windows))]
                let _ = expected;
                ensure!(
                    file.metadata()?.len() == size && hash_file(&mut file)? == hash,
                    "保存画像が変更されました。内容を確認してください"
                );
                Ok(file)
            };
            if !next.exists() {
                ensure!(
                    atomic_publish || confirm_legacy,
                    "旧形式の収集記録です。保存先を確認してから再開してください"
                );
                drop(verify(&original)?);
                publish_image(&original, &next)
                    .context("同名のファイルが存在するか、保存先へ書き込めません")?;
            }
            Ok((verify(&next)?, next))
        })
        .await??;
        let target = destination(&self.directory, &target)?;
        let since = crate::inbox::now_ms();
        self.index(target.clone(), false).await?;
        if !receipt.prefer_source
            || !self
                .sources()
                .await?
                .iter()
                .any(|source| target.starts_with(&source.path))
        {
            self.enter_inbox(&target, since).await?;
        }
        let asset: String = sqlx::query_scalar("SELECT id FROM assets WHERE path=?")
            .bind(target.to_string_lossy().as_ref())
            .fetch_one(&self.db)
            .await?;
        drop(held);
        // Only old hard-link receipts can still have a staging name here.
        #[cfg(windows)]
        ensure!(
            !stage.exists() || storage::identity(&stage) == receipt.identity,
            "一時ファイルが別の画像に置き換わっています。削除はしません"
        );
        match std::fs::remove_file(stage) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        tokio::fs::remove_file(journal).await?;
        Ok(SavedCapture {
            id: asset,
            path: target.to_string_lossy().into(),
        })
    }
    pub async fn recover_captures(&self) -> Result<CaptureRecovery> {
        let _gate = self.capture_gate.lock().await;
        let mut result = CaptureRecovery::default();
        let mut entries = match tokio::fs::read_dir(self.directory.join("capture-inbox")).await {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(result),
            Err(e) => return Err(e.into()),
        };
        let mut count = 0;
        while let Some(entry) = entries.next_entry().await? {
            if entry.path().extension().is_none_or(|s| s != "json") {
                continue;
            }
            count += 1;
            if count > 64 {
                break;
            }
            let path = entry.path();
            let recovery = async {
                let receipt = load_receipt(&path).await?;
                let target = receipt.destination.clone();
                self.finish_capture(&path, receipt, false)
                    .await
                    .with_context(|| format!("保存先: {target}"))
            }
            .await;
            match recovery {
                Ok(saved) => result.paths.push(saved.path),
                Err(error) => result.warnings.push(format!("収集の復旧: {error:#}")),
            }
        }
        Ok(result)
    }
}
