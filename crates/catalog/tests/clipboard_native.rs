#![cfg(windows)]
use anyhow::{ensure, Result};
use catalog::capture::{clipboard_png, decode_clipboard, encode_png, ClipboardFormat};
use windows_sys::Win32::{
    Foundation::*,
    System::{DataExchange::*, Memory::*, StationsAndDesktops::*, Threading::GetCurrentThreadId},
    UI::WindowsAndMessaging::*,
};

// A window station owns a separate clipboard. Never read or modify the user's
// interactive WinSta0 clipboard in this test, including on an early failure.
struct Station {
    old: HWINSTA,
    old_desktop: HDESK,
    station: HWINSTA,
    desktop: HDESK,
    window: HWND,
}
impl Drop for Station {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
            if !self.window.is_null() {
                DestroyWindow(self.window);
            }
            SetThreadDesktop(self.old_desktop);
            SetProcessWindowStation(self.old);
            if !self.desktop.is_null() {
                CloseDesktop(self.desktop);
            }
            CloseWindowStation(self.station);
        }
    }
}
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}
impl Station {
    fn create() -> Result<Self> {
        unsafe {
            let old = GetProcessWindowStation();
            let old_desktop = GetThreadDesktop(GetCurrentThreadId());
            let name = wide(&format!("EagleCloneTest-{}", uuid::Uuid::new_v4()));
            let station = CreateWindowStationW(name.as_ptr(), 1, 0x2f, std::ptr::null());
            ensure!(
                !station.is_null(),
                "CreateWindowStation: {}",
                std::io::Error::last_os_error()
            );
            let mut guard = Self {
                old,
                old_desktop,
                station,
                desktop: std::ptr::null_mut(),
                window: std::ptr::null_mut(),
            };
            ensure!(
                SetProcessWindowStation(station) != 0,
                "SetProcessWindowStation: {}",
                std::io::Error::last_os_error()
            );
            let desktop = CreateDesktopW(
                wide("CaptureTest").as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                DESKTOP_CREATEWINDOW | DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS,
                std::ptr::null(),
            );
            ensure!(
                !desktop.is_null(),
                "CreateDesktop: {}",
                std::io::Error::last_os_error()
            );
            guard.desktop = desktop;
            ensure!(
                SetThreadDesktop(desktop) != 0,
                "SetThreadDesktop: {}",
                std::io::Error::last_os_error()
            );
            guard.window = CreateWindowExW(
                0,
                wide("STATIC").as_ptr(),
                wide("Owned clipboard fixture").as_ptr(),
                0,
                0,
                0,
                1,
                1,
                HWND_MESSAGE,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            ensure!(
                !guard.window.is_null(),
                "CreateWindow: {}",
                std::io::Error::last_os_error()
            );
            Ok(guard)
        }
    }
    fn put(&self, format: u32, bytes: &[u8]) -> Result<()> {
        unsafe {
            ensure!(
                GetProcessWindowStation() == self.station,
                "Refuse fixture write outside private station"
            );
            ensure!(OpenClipboard(self.window) != 0, "OpenClipboard");
            ensure!(EmptyClipboard() != 0, "EmptyClipboard");
            let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            ensure!(!memory.is_null(), "GlobalAlloc");
            let pointer = GlobalLock(memory);
            if pointer.is_null() {
                GlobalFree(memory);
                anyhow::bail!("GlobalLock");
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer.cast::<u8>(), bytes.len());
            GlobalUnlock(memory);
            if SetClipboardData(format, memory).is_null() {
                GlobalFree(memory);
                anyhow::bail!("SetClipboardData");
            }
            ensure!(CloseClipboard() != 0, "CloseClipboard");
            Ok(())
        }
    }
}
#[test]
fn isolated_clipboard_helper() -> Result<()> {
    if std::env::var_os("EAGLECLONE_ISOLATED_CLIPBOARD_HELPER").is_none() {
        return Ok(());
    }
    let station = Station::create()?;
    let mut image = image::RgbaImage::new(2, 1);
    image.put_pixel(0, 0, image::Rgba([210, 30, 40, 120]));
    let png = encode_png(&image::DynamicImage::ImageRgba8(image))?;
    let format = unsafe { RegisterClipboardFormatW(wide("PNG").as_ptr()) };
    ensure!(format != 0, "RegisterClipboardFormat");
    station.put(format, &png)?;
    let before = unsafe { GetClipboardSequenceNumber() };
    let decoded = decode_clipboard(&clipboard_png()?, ClipboardFormat::Png)?.to_rgba8();
    assert_eq!(decoded.get_pixel(0, 0).0, [210, 30, 40, 120]);
    assert_eq!(
        unsafe { GetClipboardSequenceNumber() },
        before,
        "Reading must preserve clipboard content"
    );
    let mut dib = vec![0u8; 44];
    dib[..4].copy_from_slice(&40u32.to_le_bytes());
    dib[4..8].copy_from_slice(&1i32.to_le_bytes());
    dib[8..12].copy_from_slice(&1i32.to_le_bytes());
    dib[12..14].copy_from_slice(&1u16.to_le_bytes());
    dib[14..16].copy_from_slice(&24u16.to_le_bytes());
    dib[40..44].copy_from_slice(&[30, 60, 200, 0]);
    station.put(8, &dib)?;
    let decoded = decode_clipboard(&clipboard_png()?, ClipboardFormat::Png)?.to_rgba8();
    assert_eq!(decoded.get_pixel(0, 0).0, [200, 60, 30, 255]);
    station.put(13, &[65, 0, 0, 0])?;
    assert!(clipboard_png()
        .unwrap_err()
        .to_string()
        .contains("画像がありません"));
    station.put(format, &png)?;
    ensure!(
        unsafe { OpenClipboard(station.window) } != 0,
        "Hold clipboard"
    );
    let start = std::time::Instant::now();
    let blocked = std::thread::spawn(clipboard_png).join().unwrap();
    unsafe {
        CloseClipboard();
    }
    assert!(blocked.unwrap_err().to_string().contains("使用中"));
    assert!(start.elapsed() < std::time::Duration::from_secs(3));
    assert!(clipboard_png().is_ok());
    Ok(())
}
#[test]
#[ignore = "Requires permission to create a private WindowStation; this host returns access denied. Run explicitly with --ignored."]
fn native_clipboard_formats_are_read_in_a_private_window_station() -> Result<()> {
    let output = std::process::Command::new(std::env::current_exe()?)
        .args(["--exact", "isolated_clipboard_helper", "--nocapture"])
        .env("EAGLECLONE_ISOLATED_CLIPBOARD_HELPER", "1")
        .output()?;
    ensure!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}
