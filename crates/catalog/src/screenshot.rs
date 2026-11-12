use crate::capture::{decode_clipboard, encode_png, ClipboardFormat};
use anyhow::{ensure, Context, Result};
use image::DynamicImage;
use serde::{Deserialize, Serialize};
pub type PreviewId = uuid::Uuid;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, ts_rs::TS)]
pub struct CaptureRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}
#[derive(Serialize, ts_rs::TS)]
pub struct ScreenDraft {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub preview_path: String,
}
pub fn crop_png(png: &[u8], rect: CaptureRect) -> Result<Vec<u8>> {
    let info = crate::capture::clipboard_draft(png)?;
    ensure!(
        rect.width > 0
            && rect.height > 0
            && u64::from(rect.x) + u64::from(rect.width) <= u64::from(info.width)
            && u64::from(rect.y) + u64::from(rect.height) <= u64::from(info.height),
        "撮影範囲が画像の外側か空になっています"
    );
    let image = decode_clipboard(png, ClipboardFormat::Png)?;
    encode_png(&image.crop_imm(rect.x, rect.y, rect.width, rect.height))
}
pub fn preview_png(png: &[u8]) -> Result<Vec<u8>> {
    let image = decode_clipboard(png, ClipboardFormat::Png)?;
    encode_png(&image.thumbnail(1280, 900))
}
#[cfg(windows)]
pub fn desktop_png() -> Result<Vec<u8>> {
    use windows_sys::Win32::{
        Graphics::Gdi::*,
        UI::{HiDpi::*, WindowsAndMessaging::*},
    };
    struct Dpi(DPI_AWARENESS_CONTEXT);
    impl Drop for Dpi {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    SetThreadDpiAwarenessContext(self.0);
                }
            }
        }
    }
    struct Gdi {
        screen: HDC,
        memory: HDC,
        bitmap: HBITMAP,
        old: HGDIOBJ,
    }
    impl Drop for Gdi {
        fn drop(&mut self) {
            unsafe {
                if !self.old.is_null() && self.old as isize != -1 {
                    SelectObject(self.memory, self.old);
                }
                if !self.bitmap.is_null() {
                    DeleteObject(self.bitmap);
                }
                if !self.memory.is_null() {
                    DeleteDC(self.memory);
                }
                if !self.screen.is_null() {
                    ReleaseDC(std::ptr::null_mut(), self.screen);
                }
            }
        }
    }
    unsafe {
        let _dpi = Dpi(SetThreadDpiAwarenessContext(
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        ));
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        ensure!(
            width > 0 && height > 0 && i64::from(width) * i64::from(height) <= 32_000_000,
            "撮影できるデスクトップは3200万画素までです"
        );
        let mut gdi = Gdi {
            screen: GetDC(std::ptr::null_mut()),
            memory: std::ptr::null_mut(),
            bitmap: std::ptr::null_mut(),
            old: std::ptr::null_mut(),
        };
        ensure!(!gdi.screen.is_null(), "デスクトップを読み取れません");
        gdi.memory = CreateCompatibleDC(gdi.screen);
        ensure!(!gdi.memory.is_null(), "撮影用メモリーを作成できません");
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut pixels = std::ptr::null_mut();
        gdi.bitmap = CreateDIBSection(
            gdi.screen,
            &info,
            DIB_RGB_COLORS,
            &mut pixels,
            std::ptr::null_mut(),
            0,
        );
        ensure!(
            !gdi.bitmap.is_null() && !pixels.is_null(),
            "撮影画像を確保できません"
        );
        gdi.old = SelectObject(gdi.memory, gdi.bitmap);
        ensure!(
            !gdi.old.is_null() && gdi.old as isize != -1,
            "撮影画像を選択できません"
        );
        let length = width as usize * height as usize * 4;
        let pixels = std::slice::from_raw_parts_mut(pixels.cast::<u8>(), length);
        pixels.fill(0);
        ensure!(
            BitBlt(
                gdi.memory,
                0,
                0,
                width,
                height,
                gdi.screen,
                x,
                y,
                SRCCOPY | CAPTUREBLT
            ) != 0
                && GdiFlush() != 0,
            "画面を撮影できません。デスクトップへ戻って再試行してください"
        );
        let mut rgba = Vec::with_capacity(length);
        for pixel in pixels.chunks_exact(4) {
            rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
        }
        drop(gdi);
        let image = image::RgbaImage::from_raw(width as u32, height as u32, rgba)
            .context("撮影画像が不正です")?;
        encode_png(&DynamicImage::ImageRgba8(image))
    }
}
#[cfg(not(windows))]
pub fn desktop_png() -> Result<Vec<u8>> {
    anyhow::bail!("Windowsのデスクトップが必要です")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cropping_preserves_pixels_and_rejects_empty_outside_and_overflow() -> Result<()> {
        let mut image = image::RgbaImage::new(4, 3);
        image.put_pixel(2, 1, image::Rgba([10, 20, 30, 128]));
        let png = encode_png(&DynamicImage::ImageRgba8(image))?;
        let rect = CaptureRect {
            x: 2,
            y: 1,
            width: 2,
            height: 2,
        };
        let image = decode_clipboard(&crop_png(&png, rect)?, ClipboardFormat::Png)?.to_rgba8();
        assert_eq!(image.dimensions(), (2, 2));
        assert_eq!(image.get_pixel(0, 0).0, [10, 20, 30, 128]);
        for rect in [
            CaptureRect {
                x: 0,
                y: 0,
                width: 0,
                height: 1,
            },
            CaptureRect {
                x: 3,
                y: 1,
                width: 2,
                height: 1,
            },
            CaptureRect {
                x: u32::MAX,
                y: 0,
                width: 2,
                height: 1,
            },
        ] {
            assert!(crop_png(&png, rect).is_err());
        }
        Ok(())
    }
}
