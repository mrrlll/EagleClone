use anyhow::{ensure, Result};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
/// Windows PowerShell's Join-Path and Resolve-Path do not accept the `\\?\`
/// form that canonicalized paths take, so the script gets the plain form.
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}
static SETUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub async fn setup(directory: &Path, uninstall: bool) -> Result<String> {
    let _lock = SETUP.lock().await;
    let executable = plain(&std::env::current_exe()?);
    let folder = executable.parent().unwrap();
    let bundled = folder.join("collector");
    let (assets, target) = if bundled.is_dir() {
        // Keep this installation's registration with its host so the
        // uninstaller can remove it without opening the user's library.
        (bundled.as_path(), bundled.join("registration"))
    } else {
        (folder, plain(directory).join("browser-collector"))
    };
    let host = assets.join("eagleclone-collector-host.exe");
    let extension = assets.join("browser-extension");
    ensure!(
        uninstall || host.is_file(),
        "収集用プログラムがありません。pnpm build:collectorでビルドしてください"
    );
    ensure!(
        uninstall || extension.join("manifest.json").is_file(),
        "拡張機能がありません。pnpm build:collectorでビルドしてください"
    );
    tokio::fs::create_dir_all(&target).await?;
    let script = target.join("install.ps1");
    tokio::fs::write(&script, include_str!("../../scripts/install-collector.ps1")).await?;
    let shell = std::path::PathBuf::from(
        std::env::var_os("SystemRoot")
            .ok_or_else(|| anyhow::anyhow!("Windowsの場所を確認できません"))?,
    )
    .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut command = Command::new(shell);
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script)
        .arg("-HostExecutable")
        .arg(host)
        .arg("-ManifestDirectory")
        .arg(&target)
        .arg("-ExtensionOrigin")
        .arg(catalog::collector::extension_origin())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if uninstall {
        command.arg("-Uninstall");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = tokio::task::spawn_blocking(move || command.output()).await??;
    ensure!(
        output.status.success(),
        "ブラウザー連携の設定に失敗しました: {}",
        String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(2000)
            .collect::<String>()
    );
    Ok(extension.to_string_lossy().into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plain_drops_the_verbatim_prefix() {
        assert_eq!(plain(Path::new(r"\\?\C:\Users\a")), PathBuf::from(r"C:\Users\a"));
        assert_eq!(
            plain(Path::new(r"\\?\UNC\server\share\a")),
            PathBuf::from(r"\\server\share\a")
        );
        assert_eq!(plain(Path::new(r"C:\Users\a")), PathBuf::from(r"C:\Users\a"));
    }
}
