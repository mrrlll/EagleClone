use crate::{command_error, AppError, SharedCatalog};
use anyhow::{ensure, Result};
use std::{io::Write, path::Path, process::Command};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[cfg(any(debug_assertions, feature = "test-support"))]
pub fn isolated() -> bool {
    std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some()
}

#[cfg(not(any(debug_assertions, feature = "test-support")))]
pub fn isolated() -> bool {
    false
}

static UPDATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn apply(action: &'static str, cat: &catalog::Catalog) -> Result<()> {
    let _guard = UPDATE.lock().await;
    let sheets = cat.sheets_enabled();
    tokio::task::spawn_blocking(move || -> Result<()> {
        use std::os::windows::process::CommandExt;
        let script = tempfile::Builder::new().suffix(".ps1").tempfile()?;
        script
            .as_file()
            .write_all(include_bytes!("../../scripts/file-associations.ps1"))?;
        // Windows PowerShell opens the script itself. Close our write handle
        // while the temporary path remains owned by this process.
        let script = script.into_temp_path();
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut command =
            Command::new(Path::new(&root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
        command
            .creation_flags(0x0800_0000)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(&script)
            .arg("-Executable")
            .arg(std::env::current_exe()?)
            .args([
                "-Action",
                action,
                "-Sheets",
                if sheets { "on" } else { "off" },
            ]);
        if isolated() {
            command.arg("-Isolated");
        }
        let result = command.output()?;
        ensure!(
            result.status.success(),
            "Windows の候補登録を変更できません: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        Ok(())
    })
    .await?
}

#[tauri::command]
pub async fn set_file_associations(
    cat: State<'_, SharedCatalog>,
    enabled: bool,
) -> Result<(), AppError> {
    Ok(apply(
        if enabled { "register" } else { "remove" },
        &cat,
    )
    .await?)
}

#[tauri::command]
pub fn open_default_apps(app: AppHandle) -> Result<(), AppError> {
    app.opener()
        .open_url("ms-settings:defaultapps", None::<&str>)
        .map_err(command_error)
}

pub fn is_our_default(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "Shlwapi")]
    extern "system" {
        fn AssocQueryStringW(
            flags: u32,
            kind: u32,
            assoc: *const u16,
            extra: *const u16,
            out: *mut u16,
            len: *mut u32,
        ) -> i32;
    }
    let Some(ext) = path.extension() else {
        return false;
    };
    let association: Vec<u16> = std::iter::once(b'.' as u16)
        .chain(ext.encode_wide())
        .chain(std::iter::once(0))
        .collect();
    let mut result = vec![0; 32768];
    let mut len = result.len() as u32;
    let hr = unsafe {
        AssocQueryStringW(
            0,
            2,
            association.as_ptr(),
            std::ptr::null(),
            result.as_mut_ptr(),
            &mut len,
        )
    };
    if hr != 0 || len < 2 {
        return false;
    }
    let exe = String::from_utf16_lossy(&result[..len as usize - 1]);
    let exe = Path::new(&exe);
    exe.file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("eagleclone.exe"))
        || std::env::current_exe()
            .ok()
            .is_some_and(|ours| exe.as_os_str().eq_ignore_ascii_case(ours.as_os_str()))
}

#[cfg(test)]
mod tests {
    #[test]
    fn script_registers_the_catalog_extension_lists() {
        let script = include_str!("../../scripts/file-associations.ps1");
        for (variable, expected) in [
            ("$standard", catalog::external::STANDARD_EXTENSIONS),
            ("$tables", catalog::documents::SHEETS),
        ] {
            let list = script
                .lines()
                .find(|line| line.starts_with(variable))
                .unwrap()
                .split('\'')
                .nth(1)
                .unwrap();
            assert_eq!(list.split_whitespace().collect::<Vec<_>>(), expected);
        }
    }
}
