use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

pub const EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv", "mpg", "mpeg", "flv",
];
const DEMUXERS: &str = "mov,mp4,m4v,matroska,webm,avi,asf,mpeg,mpegvideo,flv";
pub fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}
pub fn mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "wmv" => "video/x-ms-wmv",
        "mpg" | "mpeg" => "video/mpeg",
        _ => "video/x-flv",
    }
}
pub(crate) fn open_source(path: &Path) -> Result<File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    options
        .open(path)
        .context("参照先を読めません。編集中のアプリを確認して再試行してください")
}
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
pub(crate) struct VideoInfo {
    pub width: i64,
    pub height: i64,
    pub duration_ms: Option<f64>,
    pub codec: String,
}
pub(crate) fn information(bytes: &[u8]) -> Result<VideoInfo> {
    let json: Value = serde_json::from_slice(bytes)?;
    let stream = json["streams"]
        .as_array()
        .and_then(|s| s.first())
        .context("映像トラックがありません")?;
    let mut width = stream["width"]
        .as_i64()
        .context("動画の幅を確認できません")?;
    let mut height = stream["height"]
        .as_i64()
        .context("動画の高さを確認できません")?;
    ensure!(
        width > 0
            && height > 0
            && width <= 65536
            && height <= 65536
            && width * height <= 64 * 1024 * 1024,
        "動画の寸法が大きすぎます"
    );
    let rotation = stream["side_data_list"]
        .as_array()
        .and_then(|rows| rows.iter().find_map(|r| r["rotation"].as_f64()))
        .or_else(|| {
            stream["tags"]["rotate"]
                .as_str()
                .and_then(|s| s.parse::<f64>().ok())
        })
        .unwrap_or(0.);
    if rotation.is_finite() && matches!((rotation.round() as i64).rem_euclid(360), 90 | 270) {
        std::mem::swap(&mut width, &mut height);
    }
    let duration_ms = [&stream["duration"], &json["format"]["duration"]]
        .into_iter()
        .find_map(|v| {
            v.as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .or_else(|| v.as_f64())
                .filter(|s| s.is_finite() && *s >= 0. && *s <= 1e12)
        })
        .map(|s| s * 1000.);
    let codec = stream["codec_name"]
        .as_str()
        .unwrap_or("unknown")
        .chars()
        .take(80)
        .collect();
    Ok(VideoInfo {
        width,
        height,
        duration_ms,
        codec,
    })
}
pub(crate) fn thumbnail(
    source: &Path,
    held: File,
    target: &Path,
    cancel: Option<&AtomicBool>,
) -> Result<VideoInfo> {
    // The opened read-only object keeps the path stable while external tools
    // inspect it. The blocking worker owns it, even if its async caller aborts.
    let _held = held;
    let info = information(&run(
        Command::new(tool("ffprobe")?)
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,codec_name,duration:stream_tags=rotate:stream_side_data=rotation:format=duration",
                "-of",
                "json",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                DEMUXERS,
                "-i",
            ])
            .arg(source),
        Duration::from_secs(15),
        cancel,
        1024 * 1024,
    )?)?;
    let seconds = (info.duration_ms.unwrap_or(0.) / 10000.).min(1.);
    let scale = format!(
        "scale={}:{}:force_original_aspect_ratio=decrease",
        info.width.min(512),
        info.height.min(512)
    );
    let bytes = run(
        Command::new(tool("ffmpeg")?)
            .args([
                "-v",
                "error",
                "-nostdin",
                "-threads",
                "1",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                DEMUXERS,
                "-ss",
            ])
            .arg(seconds.to_string())
            .arg("-i")
            .arg(source)
            .args([
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                "1",
                "-vf",
                &scale,
                "-threads",
                "1",
                "-f",
                "image2pipe",
                "-c:v",
                "png",
                "-pix_fmt",
                "rgba",
                "pipe:1",
            ]),
        Duration::from_secs(45),
        cancel,
        2 * 1024 * 1024,
    )?;
    let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)?;
    ensure!(
        image.width() > 0 && image.height() > 0 && image.width() <= 512 && image.height() <= 512,
        "サムネイルの寸法が不正です"
    );
    let temporary = target.with_extension("partial.png");
    std::fs::write(&temporary, bytes)?;
    if let Err(error) = std::fs::rename(&temporary, target) {
        let _ = std::fs::remove_file(temporary);
        return Err(error.into());
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metadata_rotation_missing_duration_and_invalid_dimensions() -> Result<()> {
        let info = information(br#"{"streams":[{"width":1920,"height":1080,"codec_name":"h264","duration":"N/A","side_data_list":[{"rotation":-90}]}],"format":{"duration":"2.5"}}"#)?;
        assert_eq!(
            (info.width, info.height, info.duration_ms),
            (1080, 1920, Some(2500.))
        );
        assert!(information(br#"{"streams":[{"width":999999,"height":1080}]}"#).is_err());
        assert!(information(br#"{"streams":[]}"#).is_err());
        assert_eq!(
            information(br#"{"streams":[{"width":1,"height":1}],"format":{"duration":"NaN"}}"#)?
                .duration_ms,
            None
        );
        Ok(())
    }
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
            .args(["--exact", "video::tests::process_helper", "--nocapture"])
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
