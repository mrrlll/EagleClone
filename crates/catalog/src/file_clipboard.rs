use anyhow::{ensure, Result};
use std::{os::windows::ffi::OsStrExt, path::PathBuf, sync::Mutex};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL, HWND},
    System::{DataExchange::*, Memory::*},
    UI::Shell::{DragQueryFileW, HDROP},
};

const FILES: u32 = 15; // CF_HDROP
const COPY: u32 = 1;
const MOVE: u32 = 2;
const MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(serde::Serialize, ts_rs::TS)]
pub struct FileClipboard {
    pub paths: Vec<String>,
    pub cut: bool,
    pub image: bool,
    pub sequence: u32,
}

struct OpenClipboardGuard;
impl OpenClipboardGuard {
    fn open(owner: usize) -> Result<Self> {
        for _ in 0..20 {
            if unsafe { OpenClipboard(owner as HWND) } != 0 {
                return Ok(Self);
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        anyhow::bail!("クリップボードを使用中です。少し待ってやり直してください")
    }
}
impl Drop for OpenClipboardGuard {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

struct ClipboardMemory(HGLOBAL);
impl ClipboardMemory {
    fn new(bytes: &[u8]) -> Result<Self> {
        unsafe {
            let memory = Self(GlobalAlloc(GMEM_MOVEABLE, bytes.len()));
            ensure!(
                !memory.0.is_null(),
                "クリップボード用のメモリを確保できません"
            );
            let ptr = GlobalLock(memory.0).cast::<u8>();
            ensure!(!ptr.is_null(), "クリップボード用のメモリをロックできません");
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
            GlobalUnlock(memory.0);
            Ok(memory)
        }
    }
    fn publish(mut self, format: u32) -> Result<()> {
        ensure!(
            !unsafe { SetClipboardData(format, self.0) }.is_null(),
            "クリップボードに書き込めません"
        );
        self.0 = std::ptr::null_mut(); // The clipboard owns the handle.
        Ok(())
    }
}
impl Drop for ClipboardMemory {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { GlobalFree(self.0) };
        }
    }
}

fn registered(name: &str) -> u32 {
    let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
    unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
}

pub fn sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

pub fn write(owner: usize, paths: &[PathBuf], cut: bool) -> Result<u32> {
    ensure!(
        !paths.is_empty(),
        "コピーするファイルやフォルダを選択してください"
    );
    // DROPFILES has a 20-byte header. Its pFiles offset is 20 and fWide is 1.
    let mut buffer = vec![0; 20];
    buffer[..4].copy_from_slice(&20_u32.to_le_bytes());
    buffer[16..20].copy_from_slice(&1_u32.to_le_bytes());
    for path in paths {
        for unit in path.as_os_str().encode_wide().chain([0]) {
            buffer.extend(unit.to_le_bytes());
        }
        ensure!(buffer.len() + 2 <= MAX_BYTES, "コピーするパスが多すぎます");
    }
    buffer.extend(0_u16.to_le_bytes());
    let files = ClipboardMemory::new(&buffer)?;
    let effect = ClipboardMemory::new(&(if cut { MOVE } else { COPY }).to_le_bytes())?;
    let format = registered("Preferred DropEffect");
    ensure!(format != 0, "クリップボード形式を登録できません");
    let guard = OpenClipboardGuard::open(owner)?;
    ensure!(
        unsafe { EmptyClipboard() } != 0,
        "クリップボードに書き込めません"
    );
    // Publish the effect first: if publishing the list fails, no file payload remains.
    effect.publish(format)?;
    files.publish(FILES)?;
    let written = sequence();
    drop(guard);
    Ok(written)
}

pub fn read() -> Result<FileClipboard> {
    let _guard = OpenClipboardGuard::open(0)?;
    let mut paths = Vec::new();
    let mut cut = false;
    unsafe {
        if IsClipboardFormatAvailable(FILES) != 0 {
            let handle = GetClipboardData(FILES) as HDROP;
            ensure!(
                !handle.is_null(),
                "クリップボードのファイルを読み取れません"
            );
            let count = DragQueryFileW(handle, u32::MAX, std::ptr::null_mut(), 0);
            ensure!(count <= 200_000, "貼り付けられるファイルは20万件までです");
            let mut bytes = 0;
            for index in 0..count {
                let length = DragQueryFileW(handle, index, std::ptr::null_mut(), 0);
                ensure!(
                    length > 0 && length < 32768,
                    "ファイルのパスを読み取れません"
                );
                bytes += (length as usize + 1) * 2;
                ensure!(bytes <= MAX_BYTES, "貼り付けるパスが多すぎます");
                let mut wide = vec![0; length as usize + 1];
                ensure!(
                    DragQueryFileW(handle, index, wide.as_mut_ptr(), length + 1) == length,
                    "ファイルのパスを読み取れません"
                );
                paths.push(String::from_utf16(&wide[..length as usize])?);
            }
            let format = registered("Preferred DropEffect");
            if format != 0 && IsClipboardFormatAvailable(format) != 0 {
                let memory = GetClipboardData(format) as HGLOBAL;
                if !memory.is_null() && GlobalSize(memory) >= 4 {
                    let ptr = GlobalLock(memory).cast::<u32>();
                    if !ptr.is_null() {
                        cut = ptr.read_unaligned() & MOVE != 0;
                        GlobalUnlock(memory);
                    }
                }
            }
        }
        let image = [registered("PNG"), 17, 8]
            .into_iter()
            .any(|format| format != 0 && IsClipboardFormatAvailable(format) != 0);
        Ok(FileClipboard {
            paths,
            cut,
            image,
            sequence: sequence(),
        })
    }
}

pub fn clear_cut(owner: usize, expected: u32) -> Result<()> {
    let _guard = OpenClipboardGuard::open(owner)?;
    if sequence() == expected {
        ensure!(unsafe { EmptyClipboard() } != 0, "切り取りを解除できません");
    }
    Ok(())
}

/// Orders deferred PDF clipboard writes across this application's windows.
#[derive(Default)]
pub struct PdfClipboard {
    pending: Mutex<PendingPdfCopy>,
}

#[derive(Default)]
struct PendingPdfCopy {
    request: u32,
    sequence: Option<u32>,
}

impl PdfClipboard {
    pub fn begin(&self) -> Result<u32> {
        self.begin_with(sequence)
    }

    fn begin_with(&self, snapshot: impl FnOnce() -> u32) -> Result<u32> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("コピーの順序を確認できません"))?;
        pending.request = pending.request.checked_add(1).ok_or_else(|| {
            anyhow::anyhow!("コピー要求の上限に達しました。アプリを開き直してください")
        })?;
        pending.sequence = Some(snapshot());
        Ok(pending.request)
    }

    // The OS clipboard is already locked. Keep the request lock through the
    // sequence check and publication so a new request cannot slip in between.
    fn publish_current(
        &self,
        request: u32,
        current_sequence: impl FnOnce() -> u32,
        publish: impl FnOnce() -> Result<()>,
    ) -> Result<bool> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("コピーの順序を確認できません"))?;
        if request != pending.request {
            return Ok(false);
        }
        let Some(expected) = pending.sequence.take() else {
            return Ok(false);
        };
        if expected == 0 || current_sequence() != expected {
            return Ok(false);
        }
        publish()?;
        Ok(true)
    }

    pub fn write_text_if_current(&self, owner: usize, request: u32, text: &str) -> Result<bool> {
        const CF_UNICODETEXT: u32 = 13;
        let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
        let bytes: Vec<u8> = text
            .encode_utf16()
            .chain([0])
            .flat_map(u16::to_le_bytes)
            .collect();
        let _clipboard = OpenClipboardGuard::open(owner)?;
        self.publish_current(request, sequence, || {
            let memory = ClipboardMemory::new(&bytes)?;
            ensure!(
                unsafe { EmptyClipboard() } != 0,
                "クリップボードを空にできません"
            );
            memory.publish(CF_UNICODETEXT)
        })
    }

    /// Publish both lossless PNG and a Windows bitmap for applications that expect CF_DIBV5.
    pub fn write_image_if_current(&self, owner: usize, request: u32, png: &[u8]) -> Result<bool> {
        let pixels = crate::capture::decode_clipboard(png, crate::capture::ClipboardFormat::Png)?
            .into_rgba8();
        let (width, height) = pixels.dimensions();
        let mut dib = vec![0; 124];
        dib[0..4].copy_from_slice(&124_u32.to_le_bytes());
        dib[4..8].copy_from_slice(&width.to_le_bytes());
        dib[8..12].copy_from_slice(&(-(height as i32)).to_le_bytes());
        dib[12..14].copy_from_slice(&1_u16.to_le_bytes());
        dib[14..16].copy_from_slice(&32_u16.to_le_bytes());
        dib[16..20].copy_from_slice(&3_u32.to_le_bytes()); // BI_BITFIELDS
        dib[20..24].copy_from_slice(&(width * height * 4).to_le_bytes());
        dib[40..44].copy_from_slice(&0x00ff0000_u32.to_le_bytes());
        dib[44..48].copy_from_slice(&0x0000ff00_u32.to_le_bytes());
        dib[48..52].copy_from_slice(&0x000000ff_u32.to_le_bytes());
        dib[52..56].copy_from_slice(&0xff000000_u32.to_le_bytes());
        dib[56..60].copy_from_slice(&0x73524742_u32.to_le_bytes()); // LCS_sRGB
        dib[108..112].copy_from_slice(&4_u32.to_le_bytes()); // LCS_GM_IMAGES
        dib.reserve_exact(pixels.len());
        for pixel in pixels.chunks_exact(4) {
            dib.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
        }
        let bitmap = ClipboardMemory::new(&dib)?;
        let encoded = ClipboardMemory::new(png)?;
        let png_format = registered("PNG");
        ensure!(png_format != 0, "クリップボード形式を登録できません");
        let _guard = OpenClipboardGuard::open(owner)?;
        self.publish_current(request, sequence, || {
            ensure!(
                unsafe { EmptyClipboard() } != 0,
                "クリップボードに書き込めません"
            );
            encoded.publish(png_format)?;
            bitmap.publish(17) // CF_DIBV5
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn later_pdf_copy_wins_in_either_completion_order() -> Result<()> {
        for newer_finishes_first in [false, true] {
            let clipboard = PdfClipboard::default();
            let os_sequence = Cell::new(1);
            let pasted = Cell::new("original");
            let older = clipboard.begin_with(|| os_sequence.get())?;
            let newer = clipboard.begin_with(|| os_sequence.get())?;
            let mut results = [(older, "A"), (newer, "B")];
            if newer_finishes_first {
                results.reverse();
            }
            for (request, text) in results {
                let published = clipboard.publish_current(
                    request,
                    || os_sequence.get(),
                    || {
                        assert!(clipboard.pending.try_lock().is_err());
                        pasted.set(text);
                        os_sequence.set(os_sequence.get() + 1);
                        Ok(())
                    },
                )?;
                assert_eq!(published, request == newer);
            }
            assert_eq!(pasted.get(), "B");
            assert_eq!(os_sequence.get(), 2);
        }
        Ok(())
    }

    #[test]
    fn an_external_update_invalidates_the_current_pdf_copy() -> Result<()> {
        let clipboard = PdfClipboard::default();
        let request = clipboard.begin_with(|| 12)?;
        assert!(!clipboard.publish_current(
            request,
            || 13,
            || panic!("would overwrite clipboard")
        )?);
        assert!(!clipboard.publish_current(request, || 12, || panic!("would reuse a request"))?);
        Ok(())
    }
}
