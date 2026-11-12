use anyhow::{ensure, Result};
use catalog::{
    operations::{OperationRequest, OperationState},
    search::{Filter, SearchRequest},
    Catalog, MediaKind,
};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

fn fixture(path: &Path, webm: bool) -> Result<()> {
    fixture_sized(path, webm, "320x180", "2")
}
fn fixture_sized(path: &Path, webm: bool, size: &str, duration: &str) -> Result<()> {
    let mut command = Command::new("ffmpeg");
    let input = format!("testsrc2=size={size}:rate=12");
    command.args([
        "-v", "error", "-nostdin", "-f", "lavfi", "-i", &input, "-t", duration, "-threads", "1",
    ]);
    if webm {
        command.args([
            "-c:v",
            "libvpx-vp9",
            "-deadline",
            "realtime",
            "-cpu-used",
            "8",
        ]);
    } else {
        command.args([
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ]);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = command.arg(path).output()?;
    ensure!(
        output.status.success(),
        "ffmpeg fixture: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}

#[tokio::test]
async fn mp4_and_webm_reference_thumbnails_metadata_ranges_and_reopen() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("動画📷");
    std::fs::create_dir(&root)?;
    let mp4 = root.join("日本語😀.mp4");
    let webm = root.join("映像.webm");
    fixture(&mp4, false)?;
    fixture(&webm, true)?;
    // A valid MP4 free box exercises chunk limits without a large video decode.
    let mut output = std::fs::OpenOptions::new().append(true).open(&mp4)?;
    output.write_all(&(4_u32 * 1024 * 1024 + 8).to_be_bytes())?;
    output.write_all(b"free")?;
    output.write_all(&vec![0; 4 * 1024 * 1024])?;
    drop(output);
    let bytes = std::fs::read(&mp4)?;
    let webm_bytes = std::fs::read(&webm)?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    assert_eq!(cat.register(vec![root.to_string_lossy().into()]).await?, 2);
    let assets = cat.query("".into(), 0, None).await?.items;
    for asset in &assets {
        assert_eq!(asset.kind, MediaKind::Video);
        assert_eq!((asset.width, asset.height), (320, 180));
        assert!((asset.duration_ms.unwrap() - 2000.).abs() < 10.);
        assert_eq!(
            image::image_dimensions(asset.thumbnail.as_ref().unwrap())?,
            (320, 180)
        );
        let info = cat.preview_info(&asset.id, true).await?;
        assert_eq!(info.kind, MediaKind::Video);
        assert!(!info.can_animate);
        assert!(!info.codec.unwrap().is_empty());
        assert!(cat.annotation_layers(&asset.id, 0).await.is_err());
    }
    let asset = assets.iter().find(|a| a.path.ends_with(".mp4")).unwrap();
    let id = asset.id.clone();
    let head = cat.read_media_request(&id, true, None, true).await?;
    assert_eq!(head.status, 200);
    assert!(head.data.is_empty());
    assert_eq!(head.content_length, bytes.len() as u64);
    let response = cat.read_media(&id, true, Some("bytes=0-".into())).await?;
    assert_eq!(response.status, 206);
    assert_eq!(response.content_type, "video/mp4");
    assert_eq!(response.data.len(), 1024 * 1024);
    assert_eq!(response.data, bytes[..1024 * 1024]);
    let seek = cat
        .read_media(&id, true, Some("bytes=1048576-".into()))
        .await?;
    assert_eq!(seek.data, bytes[1024 * 1024..2 * 1024 * 1024]);
    let tail = cat.read_media(&id, true, Some("bytes=-64".into())).await?;
    assert_eq!(tail.data, bytes[bytes.len() - 64..]);
    for range in [
        None,
        Some("bytes=999999999-".into()),
        Some("bytes=0-1,5-6".into()),
    ] {
        let invalid = cat.read_media(&id, true, range).await?;
        assert_eq!(invalid.status, 416);
        assert!(invalid.data.is_empty());
    }
    assert!(cat
        .read_media("unregistered", true, Some("bytes=0-".into()))
        .await
        .is_err());
    assert_eq!(
        cat.search(SearchRequest {
            filter: Filter::Format {
                value: "mp4".into()
            },
            ..Default::default()
        })
        .await?
        .total,
        1
    );
    cat.update(
        id.clone(),
        "表示名".into(),
        "動画タグ".into(),
        "メモ".into(),
        4,
    )
    .await?;
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "改名後.mp4".into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    let renamed = PathBuf::from(cat.asset(&id).await?.path);
    assert_eq!(std::fs::read(&renamed)?, bytes);
    assert_eq!(std::fs::read(&webm)?, webm_bytes);
    cat.db.close().await;
    let reopened = Catalog::open(&temp.path().join("library")).await?;
    let asset = reopened.asset(&id).await?;
    assert_eq!(asset.tags, "動画タグ");
    assert_eq!(asset.rating, 4);
    assert_eq!(asset.kind, MediaKind::Video);
    assert!((asset.duration_ms.unwrap() - 2000.).abs() < 10.);
    assert_eq!(
        reopened
            .read_media(&id, true, Some("bytes=0-63".into()))
            .await?
            .data,
        bytes[..64]
    );
    Ok(())
}

#[tokio::test]
async fn corrupt_video_keeps_its_reference_and_existing_metadata() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("broken.mp4");
    std::fs::write(&path, b"not a video")?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    assert!(cat
        .register(vec![path.to_string_lossy().into()])
        .await
        .is_err());
    let asset = cat.query("".into(), 0, None).await?.items.remove(0);
    assert_eq!(asset.kind, MediaKind::Video);
    assert!(asset.thumbnail.is_none());
    cat.update(
        asset.id.clone(),
        asset.name,
        "保持".into(),
        "メモ".into(),
        2,
    )
    .await?;
    assert!(cat.rescan().await.is_err());
    assert_eq!(cat.asset(&asset.id).await?.tags, "保持");
    assert_eq!(std::fs::read(path)?, b"not a video");
    Ok(())
}

#[tokio::test]
async fn a_playlist_disguised_as_video_cannot_fetch_external_resources() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let address = listener.local_addr()?;
    let path = temp.path().join("disguised.mp4");
    std::fs::write(&path, format!("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://{address}/unregistered.ts\n#EXT-X-ENDLIST\n"))?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    assert!(cat
        .register(vec![path.to_string_lossy().into()])
        .await
        .is_err());
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert_eq!(cat.query("".into(), 0, None).await?.total, 1);
    Ok(())
}

#[tokio::test]
async fn old_relink_journals_without_video_fields_can_reopen_and_resume() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("original.png");
    let target = temp.path().join("target.png");
    image::RgbImage::new(20, 30).save(&source)?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items.remove(0).id;
    cat.update(
        id.clone(),
        "表示名".into(),
        "引き継ぐタグ".into(),
        "メモ".into(),
        3,
    )
    .await?;
    std::fs::copy(&source, &target)?;
    std::fs::remove_file(&source)?;
    cat.register(vec![target.to_string_lossy().into()]).await?;
    let plan = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: id.clone(),
            path: target.to_string_lossy().into(),
        })
        .await?;
    sqlx::query("UPDATE operation_items SET payload=json_remove(payload,'$.merge_target.kind','$.merge_target.duration_ms') WHERE operation_id=?")
        .bind(&plan.id).execute(&cat.db).await?;
    cat.db.close().await;
    let reopened = Catalog::open(&temp.path().join("library")).await?;
    assert_eq!(
        reopened.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    let asset = reopened.asset(&id).await?;
    assert_eq!(asset.kind, MediaKind::Image);
    assert_eq!(asset.duration_ms, None);
    assert_eq!(asset.tags, "引き継ぐタグ");
    Ok(())
}

#[tokio::test]
async fn common_containers_generate_thumbnails_without_modifying_originals() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    for (extension, codec) in [
        ("m4v", "libx264"),
        ("mov", "libx264"),
        ("mkv", "mpeg4"),
        ("avi", "mpeg4"),
        ("wmv", "wmv2"),
        ("mpg", "mpeg2video"),
        ("mpeg", "mpeg2video"),
        ("flv", "flv"),
    ] {
        let path = temp.path().join(format!("動画.{extension}"));
        let mut command = Command::new("ffmpeg");
        command.args([
            "-v",
            "error",
            "-nostdin",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=160x90:r=25",
            "-t",
            "0.4",
            "-threads",
            "1",
            "-c:v",
            codec,
            "-pix_fmt",
            "yuv420p",
        ]);
        if codec == "libx264" {
            command.args(["-preset", "ultrafast"]);
        }
        if extension == "m4v" {
            command.args(["-f", "mp4"]);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.arg(&path).output()?;
        ensure!(
            output.status.success(),
            "{extension} fixture: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let original = std::fs::read(&path)?;
        assert_eq!(
            cat.register(vec![path.to_string_lossy().into()]).await?,
            1,
            "{extension}"
        );
        let asset = cat
            .query(extension.into(), 0, None)
            .await?
            .items
            .into_iter()
            .find(|a| a.path.ends_with(&format!(".{extension}")))
            .unwrap();
        assert_eq!(asset.kind, MediaKind::Video);
        assert_eq!((asset.width, asset.height), (160, 90), "{extension}");
        assert_eq!(
            image::image_dimensions(asset.thumbnail.as_ref().unwrap())?,
            (160, 90),
            "{extension}"
        );
        assert_eq!(
            cat.preview_info(&asset.id, true).await?.kind,
            MediaKind::Video
        );
        assert_eq!(
            cat.read_media(&asset.id, true, Some("bytes=0-63".into()))
                .await?
                .data,
            original[..64]
        );
        assert_eq!(std::fs::read(path)?, original);
    }
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn shared_editor_handles_do_not_prevent_reading_authorized_images_or_videos() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let temp = tempfile::tempdir()?;
    let image = temp.path().join("editor.png");
    let video = temp.path().join("editor.mp4");
    image::RgbImage::new(20, 30).save(&image)?;
    fixture(&video, false)?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    cat.register(vec![
        image.to_string_lossy().into(),
        video.to_string_lossy().into(),
    ])
    .await?;
    for asset in cat.query("".into(), 0, None).await?.items {
        let original = std::fs::read(&asset.path)?;
        let _editor = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(7)
            .open(&asset.path)?;
        cat.preview_info(&asset.id, true).await?;
        assert_eq!(
            cat.read_media(&asset.id, true, Some("bytes=0-31".into()))
                .await?
                .data,
            original[..32]
        );
        assert_eq!(std::fs::read(&asset.path)?, original);
    }
    Ok(())
}

#[tokio::test]
async fn replacement_confirmation_keeps_each_physical_videos_own_information() -> Result<()> {
    use catalog::linking::LinkChoice;
    let temp = tempfile::tempdir()?;
    let original = temp.path().join("元の動画.mp4");
    let moved = temp.path().join("移動後の動画.mp4");
    fixture(&original, false)?;
    let previous_bytes = std::fs::read(&original)?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    let id = cat.query("".into(), 0, None).await?.items.remove(0).id;
    cat.update(
        id.clone(),
        "動画の表示名".into(),
        "引き継ぐタグ".into(),
        "メモ".into(),
        4,
    )
    .await?;
    std::fs::rename(&original, &moved)?;
    cat.rescan().await?;
    fixture_sized(&original, false, "160x90", "1")?;
    let replacement_bytes = std::fs::read(&original)?;
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    let review = cat.link_reviews(0).await?.items.remove(0);
    let adopted = cat
        .resolve_link_review(review, LinkChoice::UseReplacement)
        .await?;
    assert_eq!(adopted.id, id);
    assert_eq!(adopted.tags, "引き継ぐタグ");
    assert_eq!((adopted.width, adopted.height), (160, 90));
    assert!((adopted.duration_ms.unwrap() - 1000.).abs() < 10.);
    let previous = cat
        .query("".into(), 0, None)
        .await?
        .items
        .into_iter()
        .find(|a| a.id != id)
        .unwrap();
    assert!(previous.path.ends_with("移動後の動画.mp4"));
    assert_eq!((previous.width, previous.height), (320, 180));
    assert!((previous.duration_ms.unwrap() - 2000.).abs() < 10.);
    assert!(previous.tags.is_empty());
    assert_eq!(previous.kind, MediaKind::Video);
    assert_eq!(std::fs::read(original)?, replacement_bytes);
    assert_eq!(std::fs::read(moved)?, previous_bytes);
    Ok(())
}
