use anyhow::{ensure, Result};
use std::{os::windows::ffi::OsStrExt, path::PathBuf};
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
