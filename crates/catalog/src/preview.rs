use crate::{media, video, Catalog, MediaKind};
use anyhow::{ensure, Result};
use image::ImageDecoder;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{path::PathBuf, time::UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

#[derive(Clone, Serialize, ts_rs::TS)]
pub struct PreviewInfo {
    pub asset_id: String,
    pub width: u32,
    pub height: u32,
    pub can_animate: bool,
    pub version: String,
    pub kind: MediaKind,
    pub duration_ms: Option<f64>,
    pub codec: Option<String>,
    pub page_count: Option<u32>,
}
struct MediaFile {
    path: PathBuf,
    mime: String,
    info: PreviewInfo,
    expected_identity: Option<String>,
}
pub struct MediaResponse {
    pub status: u16,
    pub content_type: String,
    pub content_range: Option<String>,
    pub data: Vec<u8>,
    pub content_length: u64,
}
impl Catalog {
    pub async fn validated_source(&self, id: &str) -> Result<PathBuf> {
        self.validated_registered_file(id, false).await
    }

    pub(crate) async fn validated_registered_file(&self, id: &str, allow_plugin: bool) -> Result<PathBuf> {
        let asset = self.asset(id).await?;
        ensure!(
            !asset.missing,
            "参照先を確認できません。再走査または再リンクしてください"
        );
        let expected: Option<String> = sqlx::query_scalar("SELECT identity FROM assets WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        let path = PathBuf::from(asset.path);
        ensure!(
            !crate::storage::is_recycle_path(&path),
            "ごみ箱内の画像は表示できません。先に復元してください"
        );
        ensure!(
            if allow_plugin { self.supports(&path) } else { crate::jobs::supported(&path) },
            "この形式は表示できません"
        );
        let canonical = tokio::fs::canonicalize(&path).await?;
        ensure!(
            path == canonical && !path.starts_with(&self.directory),
            "登録先の場所が変更されています。再走査してください"
        );
        ensure!(
            tokio::fs::metadata(&path).await?.is_file(),
            "画像ファイルがありません"
        );
        ensure!(
            expected.is_none_or(|key| crate::storage::identity(&path).as_deref() == Some(&key)),
            crate::error::AppError::source_replaced()
        );
        Ok(path)
    }
    async fn view_identity(&self, id: &str) -> Result<Option<String>> {
        if crate::external::is_external_id(id) {
            return Ok(self.external_identity(id).await?.1);
        }
        Ok(sqlx::query_scalar("SELECT identity FROM assets WHERE id=?")
            .bind(id).fetch_one(&self.db).await?)
    }
    async fn prepare_media(&self, id: &str, animate: bool, page: u32) -> Result<MediaFile> {
        let path = self.validated_view_source(id).await?;
        let meta = tokio::fs::metadata(&path).await?;
        let identity = self.view_identity(id).await?;
        let version = format!(
            "{:x}",
            Sha256::digest(format!(
                "{}:{}:{}:{}:{:?}",
                path.display(),
                meta.len(),
                meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
                page,
                identity
            ))
        );
        let extension = path.extension().unwrap().to_string_lossy().to_lowercase();
        ensure!(
            page == 0 || extension == "pdf",
            "この画像にはページがありません"
        );
        if crate::fonts::supported(&path) {
            ensure!(meta.len()<=64*1024*1024,"フォントは64MiBまで表示できます");
            return Ok(MediaFile{path,mime:if extension=="otf"{"font/otf"}else{"font/ttf"}.into(),expected_identity:identity,info:PreviewInfo{asset_id:id.into(),width:512,height:512,can_animate:false,version,kind:MediaKind::Font,duration_ms:None,codec:None,page_count:None}});
        }
        if crate::audio::supported(&path) {
            let _permit=self.preview_gate.acquire().await?;
            use sqlx::Row;
            let row = sqlx::query("SELECT duration_ms,video_codec FROM assets WHERE id=?")
                .bind(id).fetch_optional(&self.db).await?;
            let codec: Option<String> = row.as_ref().and_then(|r| r.get("video_codec"));
            let duration: Option<f64> = row.as_ref().and_then(|r| r.get("duration_ms"));
            let input=path.clone();let output=self.cache.join(format!("{id}-{version}.audio.wav"));let target=output.clone();let held=video::open_source(&path)?;
            let (playable,mime,details)=tokio::task::spawn_blocking(move||->Result<_>{let _held=held;let details=if let Some(codec)=codec {crate::audio::AudioInfo{title:String::new(),artist:String::new(),album:String::new(),duration_ms:duration,codec,sample_rate:0,channels:0,has_artwork:false}}else{crate::audio::information(&input,None)?};let (playable,mime)=crate::audio::playable(&input,&target,&details)?;Ok((playable,mime,details))}).await??;
            let original=playable==path;
            if !original {self.record_cache(&output,id,"preview").await?;}
            return Ok(MediaFile{path:playable,mime,expected_identity:if original{identity}else{None},info:PreviewInfo{asset_id:id.into(),width:512,height:512,can_animate:false,version,kind:MediaKind::Audio,duration_ms:details.duration_ms,codec:Some(details.codec),page_count:None}});
        }
        if video::supported(&path) {
            use sqlx::Row;
            let row = sqlx::query(
                "SELECT width,height,duration_ms,video_codec FROM assets WHERE id=?",
            )
            .bind(id)
            .fetch_optional(&self.db)
            .await?;
            return Ok(MediaFile {
                mime: video::mime(&path).into(),
                expected_identity: identity,
                path,
                info: PreviewInfo {
                    asset_id: id.into(),
                    width: row.as_ref().map_or(0, |r| r.get::<i64, _>("width").max(0) as u32),
                    height: row.as_ref().map_or(0, |r| r.get::<i64, _>("height").max(0) as u32),
                    can_animate: false,
                    version,
                    kind: MediaKind::Video,
                    duration_ms: row.as_ref().and_then(|r| r.get("duration_ms")),
                    codec: row.as_ref().and_then(|r| r.get("video_codec")),
                    page_count: None,
                },
            });
        }
        let can_animate = if matches!(extension.as_str(), "png" | "apng") {
            let input = path.clone();
            tokio::task::spawn_blocking(move || -> Result<bool> {
                let decoder = image::codecs::png::PngDecoder::new(std::io::BufReader::new(std::fs::File::open(input)?))?;
                Ok(decoder.is_apng()?)
            }).await??
        } else { matches!(extension.as_str(), "gif" | "webp") };
        let external = crate::formats::external(&path);
        let raster = external
            || matches!(extension.as_str(), "svg" | "tif" | "tiff" | "ico")
            || (!animate && can_animate);
        let mut output = path.clone();
        let mut pages = None;
        let (width, height, mime) = if raster {
            output = self
                .cache
                .join(format!("preview-{id}-{}.png", &version[..24]));
            let _permit = self.preview_gate.acquire().await?;
            let dimensions = if external {
                let input = path.clone();
                let target = output.clone();
                pages = tokio::task::spawn_blocking(move || -> Result<Option<u32>> {
                    if !target.exists()
                        || input
                            .extension()
                            .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
                    {
                        let held = video::open_source(&input)?;
                        Ok(crate::formats::raster(&input, held, &target, 4096, page, None)?.pages)
                    } else {
                        Ok(None)
                    }
                })
                .await??;
                image::image_dimensions(&output)?
            } else if output.exists() {
                image::image_dimensions(&output)?
            } else {
                let input = path.clone();
                let target = output.clone();
                let (w, h) =
                    tokio::task::spawn_blocking(move || media::raster(&input, &target, None))
                        .await??;
                (w as u32, h as u32)
            };
            self.record_cache(&output, id, "preview").await?;
            (dimensions.0, dimensions.1, "image/png".into())
        } else {
            ensure!(
                meta.len() <= 128 * 1024 * 1024,
                "画像が大きすぎます。外部アプリで開いてください"
            );
            let input = path.clone();
            tokio::task::spawn_blocking(move || -> Result<(u32, u32, String)> {
                let mut reader = image::ImageReader::open(input)?.with_guessed_format()?;
                reader.limits(image::Limits::default());
                let format = reader
                    .format()
                    .ok_or_else(|| anyhow::anyhow!("画像形式を確認できません"))?;
                let mime = match format {
                    image::ImageFormat::Jpeg => "image/jpeg",
                    image::ImageFormat::Png => "image/png",
                    image::ImageFormat::WebP => "image/webp",
                    image::ImageFormat::Gif => "image/gif",
                    image::ImageFormat::Bmp => "image/bmp",
                    _ => anyhow::bail!("この形式は原寸表示に対応していません"),
                };
                let mut decoder = reader.into_decoder()?;
                let (w, h) = decoder.dimensions();
                let (w, h) = if decoder.orientation()?.to_exif() >= 5 {
                    (h, w)
                } else {
                    (w, h)
                };
                ensure!(
                    u64::from(w) * u64::from(h) <= 64 * 1024 * 1024,
                    "画像が大きすぎます。外部アプリで開いてください"
                );
                Ok((w, h, mime.into()))
            })
            .await??
        };
        Ok(MediaFile {
            expected_identity: if raster { None } else { identity },
            path: output,
            mime,
            info: PreviewInfo {
                asset_id: id.into(),
                width,
                height,
                can_animate,
                version,
                kind: MediaKind::Image,
                duration_ms: None,
                codec: None,
                page_count: pages,
            },
        })
    }
    pub async fn preview_info(&self, id: &str, animate: bool) -> Result<PreviewInfo> {
        self.preview_page_info(id, animate, 0).await
    }
    pub async fn preview_page_info(
        &self,
        id: &str,
        animate: bool,
        page: u32,
    ) -> Result<PreviewInfo> {
        let _mutation = self.mutation_gate.read().await;
        let _cache = self.cache_gate.read().await;
        Ok(self.prepare_media(id, animate, page).await?.info)
    }
    pub async fn read_media(
        &self,
        id: &str,
        animate: bool,
        range: Option<String>,
    ) -> Result<MediaResponse> {
        self.read_media_request(id, animate, range, false).await
    }
    pub async fn read_media_request(
        &self,
        id: &str,
        animate: bool,
        range: Option<String>,
        head: bool,
    ) -> Result<MediaResponse> {
        self.read_media_page_request(id, animate, range, head, 0)
            .await
    }
    pub async fn read_media_page_request(
        &self,
        id: &str,
        animate: bool,
        range: Option<String>,
        head: bool,
        page: u32,
    ) -> Result<MediaResponse> {
        self.read_media_kind_request(id, animate, range, head, page, false, false)
            .await
    }
    pub async fn read_pdf_request(
        &self,
        id: &str,
        range: Option<String>,
        head: bool,
    ) -> Result<MediaResponse> {
        self.read_media_kind_request(id, false, range, head, 0, true, false)
            .await
    }
    pub async fn read_compatible_video_request(
        &self,
        id: &str,
        range: Option<String>,
        head: bool,
    ) -> Result<MediaResponse> {
        self.read_media_kind_request(id, false, range, head, 0, false, true).await
    }

    async fn read_media_kind_request(
        &self,
        id: &str,
        animate: bool,
        range: Option<String>,
        head: bool,
        page: u32,
        original_pdf: bool,
        compatible_video: bool,
    ) -> Result<MediaResponse> {
        let _read = self.media_read_gate.acquire().await?;
        let _mutation = self.mutation_gate.read().await;
        let _cache = self.cache_gate.read().await;
        let mut file = if original_pdf {
            let path = self.validated_view_source(id).await?;
            ensure!(
                path.extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("pdf")),
                "PDFではありません"
            );
            ensure!(
                tokio::fs::metadata(&path).await?.len() <= 512 * 1024 * 1024,
                "PDFは512MiBまで表示できます"
            );
            let identity = self.view_identity(id).await?;
            MediaFile {
                path,
                mime: "application/pdf".into(),
                expected_identity: identity,
                info: PreviewInfo {
                    asset_id: id.into(),
                    width: 0,
                    height: 0,
                    can_animate: false,
                    version: String::new(),
                    kind: MediaKind::Image,
                    duration_ms: None,
                    codec: None,
                    page_count: None,
                },
            }
        } else {
            self.prepare_media(id, animate, page).await?
        };
        if compatible_video {
            ensure!(file.info.kind == MediaKind::Video, "動画ではありません");
            let _conversion = self.preview_gate.acquire().await?;
            let output = self.cache.join(format!("{id}-{}.compatible.mp4", &file.info.version[..24]));
            if !output.exists() {
                let held = video::open_source(&file.path)?;
                #[cfg(windows)]
                ensure!(
                    file.expected_identity.as_ref().is_none_or(|key| {
                        crate::storage::identity_file(&held).as_ref() == Some(key)
                    }),
                    "動画のファイル ID が変わりました"
                );
                let source = file.path.clone();
                let target = output.clone();
                tokio::task::spawn_blocking(move || video::compatible_copy(&source, held, &target)).await??;
            }
            self.record_cache(&output, id, "preview").await?;
            file.path = output;
            file.mime = "video/mp4".into();
            file.expected_identity = None;
        }
        // Read the authorized object directly. Unlike the external thumbnail
        // tool, streaming does not need to keep its pathname locked against an
        // editor's rename/replace save for the lifetime of a request.
        let opened = std::fs::File::open(&file.path)?;
        #[cfg(windows)]
        if let Some(expected) = &file.expected_identity {
            ensure!(
                crate::storage::identity_file(&opened).as_ref() == Some(expected),
                "登録したファイルとFile IDが異なります。再走査してください"
            );
        }
        let mut input = tokio::fs::File::from_std(opened);
        let before = input.metadata().await?;
        let len = before.len();
        if head {
            return Ok(MediaResponse {
                status: 200,
                content_type: file.mime,
                content_range: None,
                content_length: len,
                data: vec![],
            });
        }
        let chunk = if matches!(file.info.kind,MediaKind::Video|MediaKind::Audio) || original_pdf {
            1024 * 1024
        } else {
            128 * 1024 * 1024
        };
        let parsed = parse_range(range.as_deref(), len, chunk);
        let (start, end, status) = match parsed {
            Ok(v) => v,
            Err(_) => {
                return Ok(MediaResponse {
                    status: 416,
                    content_type: file.mime,
                    content_range: Some(format!("bytes */{len}")),
                    data: vec![],
                    content_length: 0,
                })
            }
        };
        let count = end - start + 1;
        ensure!(
            count <= 128 * 1024 * 1024,
            "表示データが大きすぎます。外部アプリで開いてください"
        );
        input.seek(std::io::SeekFrom::Start(start)).await?;
        let mut bytes = vec![0; count as usize];
        input.read_exact(&mut bytes).await?;
        let after = input.metadata().await?;
        ensure!(
            before.len() == after.len() && before.modified().ok() == after.modified().ok(),
            "表示中にファイルが更新されました。再試行してください"
        );
        Ok(MediaResponse {
            content_length: bytes.len() as u64,
            status,
            content_type: file.mime,
            content_range: if status == 206 {
                Some(format!("bytes {start}-{end}/{len}"))
            } else {
                None
            },
            data: bytes,
        })
    }
}
fn parse_range(value: Option<&str>, len: u64, chunk: u64) -> Result<(u64, u64, u16)> {
    ensure!(len > 0, "空のファイルです");
    let Some(value) = value else {
        ensure!(len <= chunk, "大きな動画の表示にはRange指定が必要です");
        return Ok((0, len - 1, 200));
    };
    let value = value
        .strip_prefix("bytes=")
        .ok_or_else(|| anyhow::anyhow!("不正な範囲です"))?;
    ensure!(!value.contains(','), "複数の範囲には対応していません");
    let (start, end) = value
        .split_once('-')
        .ok_or_else(|| anyhow::anyhow!("不正な範囲です"))?;
    let (start, end) = if start.is_empty() {
        let suffix = end.parse::<u64>()?;
        ensure!(suffix > 0, "空の範囲です");
        (len.saturating_sub(suffix), len - 1)
    } else {
        let start = start.parse::<u64>()?;
        let end = if end.is_empty() {
            len - 1
        } else {
            end.parse::<u64>()?.min(len - 1)
        };
        (start, end)
    };
    ensure!(start < len && start <= end, "範囲がファイルの外側です");
    Ok((start, end.min(start.saturating_add(chunk - 1)), 206))
}
