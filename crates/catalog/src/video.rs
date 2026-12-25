use crate::media_tool::{probe_json, run, tool};
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{fs::File, path::Path, process::Command, sync::atomic::AtomicBool, time::Duration};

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
pub(crate) struct VideoInfo {
    pub width: i64,
    pub height: i64,
    pub duration_ms: Option<f64>,
    pub codec: String,
}
pub(crate) fn information(json: &Value) -> Result<VideoInfo> {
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
/// Converts a copy in the media cache when WebView cannot decode the original.
pub(crate) fn compatible_copy(source: &Path, held: File, target: &Path) -> Result<()> {
    let _held = held;
    let temporary = tempfile::Builder::new()
        .suffix(".mp4")
        .tempfile_in(target.parent().context("キャッシュ先がありません")?)?
        .into_temp_path();
    const LIMIT: u64 = 384 * 1024 * 1024;
    run(
        Command::new(tool("ffmpeg")?)
            .args(["-v", "error", "-nostdin", "-threads", "1",
                "-protocol_whitelist", "file", "-format_whitelist", DEMUXERS, "-i"])
            .arg(source)
            .args(["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
                "-vf", "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                "-c:v", "libx264", "-preset", "veryfast", "-threads", "2", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-movflags", "+faststart", "-fs"])
            .arg(LIMIT.to_string())
            .args(["-f", "mp4", "-y"])
            .arg(&temporary),
        Duration::from_secs(180), None, 1024,
    )?;
    let size = std::fs::metadata(&temporary)?.len();
    ensure!(size > 0 && size < LIMIT, "動画の変換サイズが上限を超えました");
    crate::operations::move_no_replace(&temporary, target)?;
    Ok(())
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
    let info = information(&probe_json(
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
        cancel,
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
        let info = information(&serde_json::from_slice(br#"{"streams":[{"width":1920,"height":1080,"codec_name":"h264","duration":"N/A","side_data_list":[{"rotation":-90}]}],"format":{"duration":"2.5"}}"#)?)?;
        assert_eq!(
            (info.width, info.height, info.duration_ms),
            (1080, 1920, Some(2500.))
        );
        assert!(information(&serde_json::from_slice(
            br#"{"streams":[{"width":999999,"height":1080}]}"#
        )?)
        .is_err());
        assert!(information(&serde_json::from_slice(br#"{"streams":[]}"#)?).is_err());
        assert_eq!(
            information(&serde_json::from_slice(
                br#"{"streams":[{"width":1,"height":1}],"format":{"duration":"NaN"}}"#
            )?)?
            .duration_ms,
            None
        );
        Ok(())
    }
}
