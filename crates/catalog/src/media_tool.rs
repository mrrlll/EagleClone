use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{
    io::Read,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

pub(crate) fn tool(name: &str) -> Result<PathBuf> {
    let executable = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    };
    for directory in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        if !directory.is_absolute() {
            continue;
        }
        let path = directory.join(&executable);
        if path.is_file() {
            return Ok(path.canonicalize()?);
        }
    }
    anyhow::bail!("この形式の情報取得・画像生成にはffmpegとffprobeが必要です。PATHへ追加して再試行してください（{name}が見つかりません）")
}
struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn collect<R: Read + Send + 'static>(
    input: R,
    limit: u64,
    overflow: Arc<AtomicBool>,
) -> std::thread::JoinHandle<std::io::Result<Vec<u8>>> {
    std::thread::spawn(move || {
        let mut bytes = vec![];
        input.take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            overflow.store(true, Ordering::Relaxed);
        }
        Ok(bytes)
    })
}
pub(crate) fn run(
    command: &mut Command,
    timeout: Duration,
    cancel: Option<&AtomicBool>,
    output_limit: u64,
) -> Result<Vec<u8>> {
    ensure!(
        !cancel.is_some_and(|c| c.load(Ordering::Relaxed)),
        "動画処理をキャンセルしました"
    );
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = Process(command.spawn().context("動画処理ツールを起動できません")?);
    let overflow = Arc::new(AtomicBool::new(false));
    let output = collect(
        child.0.stdout.take().unwrap(),
        output_limit,
        overflow.clone(),
    );
    let errors = collect(child.0.stderr.take().unwrap(), 64 * 1024, overflow.clone());
    let begin = Instant::now();
    let result = (|| loop {
        ensure!(
            !overflow.load(Ordering::Relaxed),
            "動画処理の出力が上限を超えました"
        );
        ensure!(
            !cancel.is_some_and(|c| c.load(Ordering::Relaxed)),
            "動画処理をキャンセルしました"
        );
        ensure!(begin.elapsed() < timeout, "動画処理が時間制限を超えました");
        if let Some(status) = child.0.try_wait()? {
            return Ok::<_, anyhow::Error>(status);
        }
        std::thread::sleep(Duration::from_millis(20));
    })();
    if result.is_err() {
        let _ = child.0.kill();
        let _ = child.0.wait();
    }
    let output = output
        .join()
        .map_err(|_| anyhow::anyhow!("動画の出力を読めません"))??;
    let errors = errors
        .join()
        .map_err(|_| anyhow::anyhow!("動画のエラー情報を読めません"))??;
    let status = result?;
    ensure!(
        !overflow.load(Ordering::Relaxed),
        "動画処理の出力が上限を超えました"
    );
    ensure!(
        status.success(),
        "動画を処理できません: {}",
        String::from_utf8_lossy(&errors)
            .chars()
            .take(600)
            .collect::<String>()
            .trim()
    );
    Ok(output)
}

pub(crate) fn probe_json(command: &mut Command, cancel: Option<&AtomicBool>) -> Result<Value> {
    let bytes = run(command, Duration::from_secs(15), cancel, 1024 * 1024)?;
    Ok(serde_json::from_slice(&bytes)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn process_helper() {
        match std::env::var("EAGLECLONE_VIDEO_PROCESS_HELPER").as_deref() {
            Ok("output") => {
                use std::io::Write;
                let _ = std::io::stdout().write_all(&vec![0; 1024 * 1024]);
            }
            Ok("slow") => std::thread::sleep(Duration::from_secs(5)),
            _ => (),
        }
    }
    fn helper(mode: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "media_tool::tests::process_helper",
                "--nocapture",
            ])
            .env("EAGLECLONE_VIDEO_PROCESS_HELPER", mode);
        command
    }
    #[test]
    fn process_output_timeout_and_cancellation_are_bounded() -> Result<()> {
        let error = run(&mut helper("output"), Duration::from_secs(5), None, 4096).unwrap_err();
        assert!(error.to_string().contains("上限"));
        let error = run(&mut helper("slow"), Duration::from_millis(100), None, 4096).unwrap_err();
        assert!(error.to_string().contains("時間制限"));
        let cancel = Arc::new(AtomicBool::new(false));
        let trigger = cancel.clone();
        let worker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            trigger.store(true, Ordering::Relaxed);
        });
        let begin = Instant::now();
        let error = run(
            &mut helper("slow"),
            Duration::from_secs(5),
            Some(&cancel),
            4096,
        )
        .unwrap_err();
        worker.join().unwrap();
        assert!(error.to_string().contains("キャンセル"));
        assert!(begin.elapsed() < Duration::from_secs(3));
        Ok(())
    }
}
