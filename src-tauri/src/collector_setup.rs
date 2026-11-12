use anyhow::{ensure, Result};
use std::{
    path::Path,
    process::{Command, Stdio},
};
static SETUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub async fn setup(directory: &Path, uninstall: bool) -> Result<String> {
    let _lock = SETUP.lock().await;
    let executable = std::env::current_exe()?;
    let folder = executable.parent().unwrap();
    let host = folder.join("eagleclone-collector-host.exe");
    let extension = folder.join("browser-extension");
    ensure!(
        uninstall || host.is_file(),
        "収集用プログラムがありません。pnpm build:collectorでビルドしてください"
    );
    ensure!(
        uninstall || extension.join("manifest.json").is_file(),
        "拡張機能がありません。pnpm build:collectorでビルドしてください"
    );
    let target = directory.join("browser-collector");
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
