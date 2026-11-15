// "ログイン時に自動的に起動する": a value under the current user's Run key
// that starts this exe hidden in the tray. No administrator rights needed.
use anyhow::{ensure, Result};
use std::process::{Command, Stdio};

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
/// Started by Windows at sign-in: stay in the tray.
pub const HIDDEN_ARG: &str = "--hidden";

/// Isolated test runs use their own value, so they never touch the real one.
fn value_name() -> &'static str {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
        return "EagleCloneTest";
    }
    "EagleClone"
}

fn reg() -> Command {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let mut command = Command::new(std::path::Path::new(&root).join("System32").join("reg.exe"));
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

pub fn enabled() -> bool {
    reg()
        .args(["query", RUN_KEY, "/v", value_name()])
        .status()
        .is_ok_and(|s| s.success())
}

pub fn set(enable: bool) -> Result<()> {
    let output = if enable {
        let exe = std::env::current_exe()?;
        let data = format!("\"{}\" {HIDDEN_ARG}", exe.display());
        reg()
            .args(["add", RUN_KEY, "/v", value_name(), "/t", "REG_SZ", "/d"])
            .arg(data)
            .arg("/f")
            .output()?
    } else {
        if !enabled() {
            return Ok(());
        }
        reg()
            .args(["delete", RUN_KEY, "/v", value_name(), "/f"])
            .output()?
    };
    ensure!(
        output.status.success(),
        "自動起動の登録を変更できません: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}
