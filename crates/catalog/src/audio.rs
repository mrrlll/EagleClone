use crate::{video, Catalog};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs::File,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::AtomicBool,
    time::Duration,
};
pub const EXTENSIONS: &[&str] = &[
    "mp3", "wav", "flac", "m4a", "ogg", "opus", "aac", "aif", "aiff", "wma",
];
const DEMUXERS: &str = "mp3,wav,flac,mov,mp4,m4a,ogg,aac,aiff,asf";
pub fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct AudioInfo {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: Option<f64>,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub has_artwork: bool,
}
pub(crate) fn information(path: &Path, cancel: Option<&AtomicBool>) -> Result<AudioInfo> {
    let bytes=video::run(Command::new(video::tool("ffprobe")?).args(["-v","error","-show_entries","stream=codec_type,codec_name,sample_rate,channels,duration:stream_disposition=attached_pic:format=duration:format_tags=title,artist,album","-of","json","-protocol_whitelist","file","-format_whitelist",DEMUXERS,"-i"]).arg(path),Duration::from_secs(15),cancel,1024*1024)?;
    let json: Value = serde_json::from_slice(&bytes)?;
    let streams = json["streams"]
        .as_array()
        .context("音声トラックがありません")?;
    let audio = streams
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .context("音声トラックがありません")?;
    let text = |key: &str| {
        json["format"]["tags"]
            .as_object()
            .and_then(|tags| tags.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)))
            .and_then(|(_, v)| v.as_str())
            .unwrap_or("")
            .chars()
            .take(2048)
            .collect::<String>()
    };
    let result = AudioInfo {
        title: text("title"),
        artist: text("artist"),
        album: text("album"),
        duration_ms: [&audio["duration"], &json["format"]["duration"]]
            .into_iter()
            .find_map(|v| {
                v.as_str()
                    .and_then(|v| v.parse::<f64>().ok())
                    .or_else(|| v.as_f64())
                    .filter(|v| v.is_finite() && *v >= 0. && *v <= 1e9)
            })
            .map(|v| v * 1000.),
        codec: audio["codec_name"].as_str().unwrap_or("unknown").into(),
        sample_rate: audio["sample_rate"]
            .as_str()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
        channels: audio["channels"].as_u64().unwrap_or(0) as u32,
        has_artwork: streams
            .iter()
            .any(|s| s["disposition"]["attached_pic"].as_i64() == Some(1)),
    };
    Ok(result)
}
fn input<'a>(command: &'a mut Command, path: &Path) -> &'a mut Command {
    command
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
            "-i",
        ])
        .arg(path)
}
pub(crate) fn thumbnail(
    path: &Path,
    _held: File,
    target: &Path,
    cancel: Option<&AtomicBool>,
) -> Result<video::VideoInfo> {
    let info = information(path, cancel)?;
    let artwork = if info.has_artwork {
        video::run(
            input(&mut Command::new(video::tool("ffmpeg")?), path).args([
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                "1",
                "-vf",
                "scale=512:512:force_original_aspect_ratio=decrease",
                "-threads",
                "1",
                "-f",
                "image2pipe",
                "-c:v",
                "png",
                "pipe:1",
            ]),
            Duration::from_secs(20),
            cancel,
            16 * 1024 * 1024,
        )
        .ok()
    } else {
        None
    };
    if let Some(bytes) = artwork {
        let mut reader =
            image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()?;
        reader.limits(image::Limits::default());
        reader.decode()?.thumbnail(512, 512).save(target)?;
    } else {
        crate::media::render_svg(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="16" fill="#24333e"/><circle cx="256" cy="256" r="155" fill="#19252e" stroke="#435c6d" stroke-width="2"/><circle cx="256" cy="256" r="86" fill="none" stroke="#344956" stroke-width="16"/><path d="M291 166v163a38 28 0 1 1-18-24V191l78-17v117a38 28 0 1 1-18-24V148z" fill="#96b6c9"/></svg>"##,
            &resvg::usvg::Options::default(),
            target,
        )?;
    }
    Ok(video::VideoInfo {
        width: 512,
        height: 512,
        duration_ms: info.duration_ms,
        codec: info.codec,
    })
}
pub(crate) fn playable(path: &Path, cache: &Path, info: &AudioInfo) -> Result<(PathBuf, String)> {
    let ext = path
        .extension()
        .unwrap()
        .to_string_lossy()
        .to_ascii_lowercase();
    let native = match ext.as_str() {
        "mp3" => Some("audio/mpeg"),
        "flac" => Some("audio/flac"),
        "m4a" if info.codec == "aac" => Some("audio/mp4"),
        "ogg" | "opus" => Some("audio/ogg"),
        "wav"
            if matches!(
                info.codec.as_str(),
                "pcm_s16le" | "pcm_u8" | "pcm_f32le" | "pcm_s24le"
            ) =>
        {
            Some("audio/wav")
        }
        _ => None,
    };
    if let Some(mime) = native {
        return Ok((path.into(), mime.into()));
    }
    ensure!(
        info.duration_ms.is_some_and(|duration|duration <= 5_000_000.),
        "この音声は変換上限を超えています。外部アプリで開いてください"
    );
    if !cache.exists() {
        let temporary = cache.with_extension("partial.wav");
        let result = video::run(
            input(&mut Command::new(video::tool("ffmpeg")?), path)
                .args([
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-sn",
                    "-dn",
                    "-ac",
                    "2",
                    "-ar",
                    "48000",
                    "-c:a",
                    "pcm_s16le",
                    "-threads",
                    "1",
                    "-fs",
                    "1073741824",
                    "-f",
                    "wav",
                    "-y",
                ])
                .arg(&temporary),
            Duration::from_secs(120),
            None,
            1024,
        );
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
            result?;
        }
        if std::fs::metadata(&temporary)?.len() >= 1_073_741_824 {let _=std::fs::remove_file(&temporary);anyhow::bail!("音声の変換サイズが上限を超えました");}
        std::fs::rename(temporary, cache)?;
    }
    Ok((cache.into(), "audio/wav".into()))
}
impl Catalog {
    pub async fn audio_info(&self, id: &str) -> Result<AudioInfo> {
        let _guard = self.mutation_gate.read().await;
        let path = self.validated_source(id).await?;
        ensure!(supported(&path), "音声ではありません");
        let held = video::open_source(&path)?;
        tokio::task::spawn_blocking(move || {
            let _held = held;
            information(&path, None)
        })
        .await?
    }
}
