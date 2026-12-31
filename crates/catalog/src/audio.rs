use crate::{media_tool, video, Catalog};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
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
    let json = media_tool::probe_json(
        Command::new(media_tool::tool("ffprobe")?)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,codec_name,sample_rate,channels,duration:stream_disposition=attached_pic:format=duration:format_tags=title,artist,album",
                "-of",
                "json",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                DEMUXERS,
                "-i",
            ])
            .arg(path),
        cancel,
    )?;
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
fn artwork_png(path: &Path, cancel: Option<&AtomicBool>) -> Result<Vec<u8>> {
    media_tool::run(
        input(&mut Command::new(media_tool::tool("ffmpeg")?), path).args([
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
}

pub(crate) fn thumbnail(
    path: &Path,
    _held: File,
    target: &Path,
    cancel: Option<&AtomicBool>,
) -> Result<video::VideoInfo> {
    let info = information(path, cancel)?;
    let artwork = if info.has_artwork {
        artwork_png(path, cancel).ok()
    } else {
        None
    };
    // Artwork first; otherwise the waveform, and the note only when the
    // sound cannot be decoded.
    let waveform = if artwork.is_none() {
        peaks(path, &info, cancel).ok()
    } else {
        None
    };
    if let Some(bytes) = artwork {
        let mut reader =
            image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()?;
        reader.limits(image::Limits::default());
        reader.decode()?.thumbnail(512, 512).save(target)?;
    } else if let Some(peaks) = waveform.filter(|p| !p.is_empty()) {
        crate::media::render_svg(
            &waveform_svg(&peaks),
            &resvg::usvg::Options::default(),
            target,
        )?;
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
/// Points kept per second of sound, and the most kept for a whole file.
const PEAKS_PER_SECOND: f64 = 50.;
pub const MAX_PEAKS: usize = 1000;
/// Decoded samples read at most: long files are read at a lower rate.
const SAMPLE_BUDGET: f64 = 2_000_000.;

/// The loudest sample in each slice of the sound, 0-255, scaled so that the
/// loudest slice is 255 (quiet recordings still show their shape).
pub(crate) fn peaks(path: &Path, info: &AudioInfo, cancel: Option<&AtomicBool>) -> Result<Vec<u8>> {
    let seconds = info.duration_ms.unwrap_or(0.) / 1000.;
    ensure!(seconds > 0., "音声の長さがわかりません");
    ensure!(seconds <= 5_000., "波形を作れる長さを超えています");
    let rate = (SAMPLE_BUDGET / seconds).clamp(200., 8000.).round() as u32;
    let bytes = media_tool::run(
        input(&mut Command::new(media_tool::tool("ffmpeg")?), path).args([
            "-map",
            "0:a:0",
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            "1",
            "-ar",
            &rate.to_string(),
            "-c:a",
            "pcm_s16le",
            "-f",
            "s16le",
            "pipe:1",
        ]),
        Duration::from_secs(60),
        cancel,
        // Room over the budget: the length in the tags can be short.
        (SAMPLE_BUDGET as u64) * 2 * 3,
    )?;
    let samples: Vec<i16> = bytes
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect();
    Ok(reduce(&samples, peak_count(seconds)))
}

pub(crate) fn peak_count(seconds: f64) -> usize {
    ((seconds * PEAKS_PER_SECOND).ceil() as usize).clamp(16, MAX_PEAKS)
}

/// Splits `samples` into `count` slices and keeps each slice's loudest value.
pub(crate) fn reduce(samples: &[i16], count: usize) -> Vec<u8> {
    if samples.is_empty() || count == 0 {
        return vec![];
    }
    let count = count.min(samples.len());
    let raw: Vec<u16> = (0..count)
        .map(|i| {
            let start = i * samples.len() / count;
            let end = ((i + 1) * samples.len() / count).max(start + 1);
            samples[start..end]
                .iter()
                .map(|s| s.unsigned_abs())
                .max()
                .unwrap_or(0)
        })
        .collect();
    let loudest = raw.iter().copied().max().unwrap_or(0).max(1) as f64;
    raw.into_iter()
        .map(|v| ((v as f64 / loudest) * 255.).round() as u8)
        .collect()
}

/// The tile for a sound without artwork: mirrored bars on the audio colours.
pub(crate) fn waveform_svg(peaks: &[u8]) -> String {
    const BARS: usize = 36;
    let (left, width, middle, reach) = (48., 416., 256., 150.);
    let step = width / BARS as f64;
    let mut bars = String::new();
    for i in 0..BARS {
        let start = (i * peaks.len() / BARS).min(peaks.len() - 1);
        let end = ((i + 1) * peaks.len() / BARS).clamp(start + 1, peaks.len());
        let peak = peaks[start..end].iter().copied().max().unwrap_or(0) as f64 / 255.;
        let half = (peak * reach).max(3.);
        bars.push_str(&format!(
            r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" rx="{:.1}"/>"#,
            left + i as f64 * step + step * 0.18,
            middle - half,
            step * 0.64,
            half * 2.,
            step * 0.3,
        ));
    }
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="16" fill="#24333e"/><g fill="#96b6c9">{bars}</g></svg>"##
    )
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
        info.duration_ms
            .is_some_and(|duration| duration <= 5_000_000.),
        "この音声は変換上限を超えています。外部アプリで開いてください"
    );
    if !cache.exists() {
        let temporary = cache.with_extension("partial.wav");
        let result = media_tool::run(
            input(&mut Command::new(media_tool::tool("ffmpeg")?), path)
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
        if std::fs::metadata(&temporary)?.len() >= 1_073_741_824 {
            let _ = std::fs::remove_file(&temporary);
            anyhow::bail!("音声の変換サイズが上限を超えました");
        }
        std::fs::rename(temporary, cache)?;
    }
    Ok((cache.into(), "audio/wav".into()))
}
impl Catalog {
    /// The sound's peaks for the player's waveform (see `peaks`), kept in the
    /// cache beside the thumbnails until the file changes.
    pub async fn audio_waveform(&self, id: &str) -> Result<Vec<u8>> {
        let _guard = self.mutation_gate.read().await;
        let path = self.validated_view_source(id).await?;
        ensure!(supported(&path), "音声ではありません");
        let meta = tokio::fs::metadata(&path).await?;
        let version = format!(
            "{:x}",
            <sha2::Sha256 as sha2::Digest>::digest(format!(
                "waveform1:{}:{}:{}",
                path.display(),
                meta.len(),
                meta.modified()?
                    .duration_since(std::time::UNIX_EPOCH)?
                    .as_nanos(),
            ))
        );
        let cached = self.cache.join(format!("{id}-{}.waveform", &version[..16]));
        if let Ok(bytes) = tokio::fs::read(&cached).await {
            self.record_cache(&cached, id, "waveform").await?;
            return Ok(bytes);
        }
        let held = video::open_source(&path)?;
        let target = cached.clone();
        let peaks = {
            let _permit = self.preview_gate.acquire().await?;
            tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
                let _held = held;
                let info = information(&path, None)?;
                let peaks = peaks(&path, &info, None)?;
                let temporary = target.with_extension("partial.waveform");
                std::fs::write(&temporary, &peaks)?;
                std::fs::rename(&temporary, &target)?;
                Ok(peaks)
            })
            .await??
        };
        self.record_cache(&cached, id, "waveform").await?;
        Ok(peaks)
    }
    pub async fn audio_info(&self, id: &str) -> Result<AudioInfo> {
        let _guard = self.mutation_gate.read().await;
        let path = self.validated_view_source(id).await?;
        ensure!(supported(&path), "音声ではありません");
        let held = video::open_source(&path)?;
        tokio::task::spawn_blocking(move || {
            let _held = held;
            information(&path, None)
        })
        .await?
    }

    pub async fn reader_audio_artwork(&self, id: &str) -> Result<Vec<u8>> {
        let _guard = self.mutation_gate.read().await;
        let path = self.validated_view_source(id).await?;
        ensure!(supported(&path), "音声ではありません");
        let held = video::open_source(&path)?;
        let _permit = self.preview_gate.acquire().await?;
        tokio::task::spawn_blocking(move || {
            let _held = held;
            if information(&path, None)?.has_artwork {
                artwork_png(&path, None)
            } else {
                Ok(vec![])
            }
        })
        .await?
    }
}

#[cfg(test)]
mod waveform_tests {
    use super::*;
    #[test]
    fn keeps_the_loudest_sample_of_each_slice() {
        let samples = [0, 100, -200, 50, 0, 0, 400, -400];
        assert_eq!(reduce(&samples, 4), vec![64, 128, 0, 255]);
        assert_eq!(reduce(&[], 4), Vec::<u8>::new());
        // Fewer samples than slices: one slice per sample.
        assert_eq!(reduce(&[10, -20], 8), vec![128, 255]);
        // Silence stays flat.
        assert_eq!(reduce(&[0, 0, 0], 3), vec![0, 0, 0]);
    }
    #[test]
    fn counts_points_by_length() {
        assert_eq!(peak_count(0.25), 16);
        assert_eq!(peak_count(2.), 100);
        assert_eq!(peak_count(540.), MAX_PEAKS);
    }
    #[test]
    fn draws_a_bar_per_slice() {
        let svg = waveform_svg(&[0, 255, 128]);
        assert_eq!(svg.matches("<rect").count(), 37);
        assert!(resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).is_ok());
    }
}
