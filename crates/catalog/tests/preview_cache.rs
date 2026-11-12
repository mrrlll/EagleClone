use anyhow::Result;
use catalog::Catalog;
use std::path::Path;
#[cfg(windows)]
#[tokio::test]
async fn same_path_size_and_time_replacement_refreshes_preview_by_file_id() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("原本.tiff");
    image::RgbImage::from_pixel(20, 30, image::Rgb([200, 30, 20])).save(&source)?;
    let before = std::fs::metadata(&source)?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let asset = cat.query("原本".into(), 0, None).await?.items.remove(0);
    cat.update(
        asset.id.clone(),
        asset.name,
        "保持するタグ".into(),
        "保持するメモ".into(),
        4,
    )
    .await?;
    let first = cat.preview_info(&asset.id, false).await?;
    let red = cat.read_media(&asset.id, false, None).await?;
    assert_eq!(
        image::load_from_memory(&red.data)?
            .to_rgb8()
            .get_pixel(0, 0)
            .0,
        [200, 30, 20]
    );
    let replacement = dir.path().join("置換用.tiff");
    image::RgbImage::from_pixel(20, 30, image::Rgb([20, 60, 200])).save(&replacement)?;
    assert_eq!(std::fs::metadata(&replacement)?.len(), before.len());
    let blue = std::fs::read(&replacement)?;
    std::fs::remove_file(&source)?;
    std::fs::rename(replacement, &source)?;
    std::fs::File::options()
        .write(true)
        .open(&source)?
        .set_times(std::fs::FileTimes::new().set_modified(before.modified()?))?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let current = cat.query("原本".into(), 0, None).await?.items.remove(0);
    assert_eq!(current.id, asset.id);
    assert_eq!(
        (current.tags, current.note, current.rating),
        ("保持するタグ".into(), "保持するメモ".into(), 4)
    );
    let second = cat.preview_info(&asset.id, false).await?;
    assert_ne!(first.version, second.version);
    let rendered = cat.read_media(&asset.id, false, None).await?;
    assert_eq!(
        image::load_from_memory(&rendered.data)?
            .to_rgb8()
            .get_pixel(0, 0)
            .0,
        [20, 60, 200]
    );
    assert_eq!(std::fs::read(&source)?, blue);
    Ok(())
}
#[tokio::test]
async fn preview_originals_ranges_gif_pause_and_missing() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let images = dir.path().join("images");
    std::fs::create_dir(&images)?;
    for extension in ["png", "jpg", "webp", "bmp", "tiff"] {
        image::RgbImage::from_pixel(20, 30, image::Rgb([20, 80, 160]))
            .save(images.join(format!("画像.{extension}")))?;
    }
    let gif = images.join("動画.gif");
    {
        let mut encoder = image::codecs::gif::GifEncoder::new(std::fs::File::create(&gif)?);
        encoder.set_repeat(image::codecs::gif::Repeat::Infinite)?;
        encoder.encode_frames(
            [
                image::Frame::from_parts(
                    image::RgbaImage::from_pixel(20, 30, image::Rgba([255, 0, 0, 255])),
                    0,
                    0,
                    image::Delay::from_numer_denom_ms(50, 1),
                ),
                image::Frame::from_parts(
                    image::RgbaImage::from_pixel(20, 30, image::Rgba([0, 0, 255, 255])),
                    0,
                    0,
                    image::Delay::from_numer_denom_ms(50, 1),
                ),
            ]
            .into_iter(),
        )?;
    }
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![images.to_string_lossy().into()]).await?;
    let assets = cat.query("".into(), 0, None).await?.items;
    for asset in &assets {
        let info = cat.preview_info(&asset.id, true).await?;
        assert_eq!((info.width, info.height), (20, 30));
        let response = cat.read_media(&asset.id, true, None).await?;
        assert_eq!(response.status, 200);
        assert!(response.content_type.starts_with("image/"));
        if !asset.path.ends_with("tiff") {
            assert_eq!(response.data, std::fs::read(&asset.path)?);
        } else {
            assert_eq!(image::load_from_memory(&response.data)?.width(), 20);
        }
    }
    let animated = assets.iter().find(|a| a.path.ends_with("gif")).unwrap();
    assert!(cat.preview_info(&animated.id, true).await?.can_animate);
    let paused = cat.read_media(&animated.id, false, None).await?;
    assert_eq!(paused.content_type, "image/png");
    assert_eq!(
        image::load_from_memory(&paused.data)?
            .to_rgba8()
            .get_pixel(0, 0)
            .0,
        [255, 0, 0, 255]
    );
    let png = assets.iter().find(|a| a.path.ends_with("png")).unwrap();
    let bytes = std::fs::read(&png.path)?;
    let part = cat
        .read_media(&png.id, true, Some("bytes=2-8".into()))
        .await?;
    assert_eq!(part.status, 206);
    assert_eq!(part.data, bytes[2..=8]);
    assert_eq!(
        part.content_range,
        Some(format!("bytes 2-8/{}", bytes.len()))
    );
    assert_eq!(
        cat.read_media(&png.id, true, Some("bytes=-4".into()))
            .await?
            .data,
        bytes[bytes.len() - 4..]
    );
    for range in [
        "bytes=999999-",
        "bytes=9-3",
        "bytes=0-1,5-6",
        "invalid",
        "bytes=-0",
    ] {
        assert_eq!(
            cat.read_media(&png.id, true, Some(range.into()))
                .await?
                .status,
            416
        );
    }
    assert!(cat.read_media("../outside", true, None).await.is_err());
    std::fs::remove_file(&png.path)?;
    assert!(cat.preview_info(&png.id, true).await.is_err());
    Ok(())
}
#[tokio::test]
async fn svg_raster_blocks_external_images_and_limits_large_images() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let external = dir.path().join("outside.png");
    image::RgbImage::from_pixel(10, 10, image::Rgb([255, 0, 0])).save(&external)?;
    let svg = dir.path().join("図.svg");
    std::fs::write(
        &svg,
        format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="600"><rect width="1000" height="600" fill="#fff"/><image href="{}" width="1000" height="600"/><script>alert(1)</script></svg>"##,
            external.display()
        ),
    )?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![svg.to_string_lossy().into()]).await?;
    let asset = cat.query("図".into(), 0, None).await?.items.remove(0);
    let media = cat.read_media(&asset.id, true, None).await?;
    assert_eq!(media.content_type, "image/png");
    let pixels = image::load_from_memory(&media.data)?.to_rgba8();
    assert_eq!(pixels.dimensions(), (1000, 600));
    assert_eq!(pixels.get_pixel(50, 50).0, [255, 255, 255, 255]);
    assert!(external.exists());
    let huge = dir.path().join("巨大.svg");
    std::fs::write(
        &huge,
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"/>"#,
    )?;
    cat.register(vec![huge.to_string_lossy().into()]).await?;
    let asset = cat.query("巨大".into(), 0, None).await?.items.remove(0);
    assert!(cat.preview_info(&asset.id, true).await.is_err());
    assert!(huge.exists());
    Ok(())
}
#[tokio::test]
async fn exif_orientation_matches_original_preview() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("回転.jpg");
    image::RgbImage::new(12, 24).save(&source)?;
    let bytes = std::fs::read(&source)?;
    let exif = b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    let mut rotated = bytes[..2].to_vec();
    rotated.extend_from_slice(&[0xff, 0xe1]);
    rotated.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    rotated.extend_from_slice(exif);
    rotated.extend_from_slice(&bytes[2..]);
    std::fs::write(&source, rotated)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let asset = cat.query("".into(), 0, None).await?.items.remove(0);
    assert_eq!((asset.width, asset.height), (24, 12));
    let info = cat.preview_info(&asset.id, true).await?;
    assert_eq!((info.width, info.height), (24, 12));
    Ok(())
}
#[tokio::test]
async fn lru_cache_eviction_regeneration_and_originals_are_separate() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let images = dir.path().join("images");
    std::fs::create_dir(&images)?;
    for name in ["a.png", "b.png", "c.png"] {
        image::RgbaImage::new(20, 30).save(images.join(name))?;
    }
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![images.to_string_lossy().into()]).await?;
    let assets = cat.query("".into(), 0, None).await?.items;
    for (i, a) in assets.iter().enumerate() {
        sqlx::query("UPDATE cache_files SET last_used=? WHERE asset_id=?")
            .bind(i as f64 + 1.0)
            .bind(&a.id)
            .execute(&cat.db)
            .await?;
    }
    cat.touch_cache(&[assets[0].id.clone()]).await?;
    let kept = assets[0].thumbnail.as_ref().unwrap();
    let size = std::fs::metadata(kept)?.len();
    let stats = cat.maintain_cache(size).await?;
    assert_eq!(stats.files, 1);
    assert_eq!(stats.evicted, 2);
    assert_eq!(stats.bytes, size as f64);
    assert!(Path::new(kept).exists());
    for a in &assets {
        assert!(Path::new(&a.path).exists());
        assert!(!cat.asset(&a.id).await?.missing);
    }
    sqlx::query("INSERT INTO cache_files VALUES(?,?,'preview',0,10)")
        .bind(&assets[0].path)
        .bind(&assets[0].id)
        .execute(&cat.db)
        .await?;
    cat.maintain_cache(catalog::cache::DEFAULT_LIMIT).await?;
    assert!(Path::new(&assets[0].path).exists());
    cat.maintain_cache(0).await?;
    assert_eq!(cat.cache_stats().await?.bytes, 0.0);
    cat.register(vec![assets[0].path.clone()]).await?;
    assert!(cat.asset(&assets[0].id).await?.thumbnail.is_some());
    assert_eq!(cat.asset(&assets[0].id).await?.name, assets[0].name);
    assert_eq!(cat.query("".into(), 0, None).await?.total, 3);
    Ok(())
}

#[tokio::test]
async fn reopened_cache_is_accounted_then_reconciled_by_the_worker() -> Result<()> {
    use catalog::jobs::{JobManager, JobRequest, JobState};
    use std::{sync::Arc, time::Duration};
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("残す原本.png");
    image::RgbaImage::new(20, 30).save(&source)?;
    let data = dir.path().join("data");
    let cat = Catalog::open(&data).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let asset = cat.query("".into(), 0, None).await?.items.remove(0);
    let bytes = cat.cache_stats().await?.bytes;
    assert!(bytes > 0.0);
    std::fs::remove_file(asset.thumbnail.as_ref().unwrap())?;
    cat.db.close().await;
    drop(cat);

    let cat = Arc::new(Catalog::open(&data).await?);
    // Opening restores the known size without synchronously walking all files.
    assert_eq!(cat.cache_stats().await?.bytes, bytes);
    let manager = JobManager::new(cat.clone());
    let job = manager.submit(JobRequest::Refresh { ids: vec![] })?;
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let info = manager.list().into_iter().find(|j| j.id == job).unwrap();
            if info.state.terminal() {
                assert_eq!(info.state, JobState::Completed);
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    assert_eq!(cat.cache_stats().await?.bytes, 0.0);
    assert_eq!(cat.cache_stats().await?.files, 0);
    assert!(cat.asset(&asset.id).await?.thumbnail.is_none());
    assert!(!cat.asset(&asset.id).await?.missing);
    assert!(source.exists());
    Ok(())
}

#[tokio::test]
async fn apng_animation_original_and_static_preview() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let png = dir.path().join("animation.png");
    let apng = dir.path().join("animation.apng");
    let bytes = include_bytes!("fixtures/hover.apng");
    std::fs::write(&png, bytes)?;
    std::fs::write(&apng, bytes)?;
    let still = dir.path().join("still.png");
    image::RgbaImage::from_pixel(2,2,image::Rgba([20,30,40,255])).save(&still)?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![png.to_string_lossy().into(),apng.to_string_lossy().into(),still.to_string_lossy().into()]).await?;
    let assets = cat.query("".into(),0,None).await?.items;
    assert_eq!(assets.len(),3);
    for asset in assets {
        let animated = !asset.path.ends_with("still.png");
        assert_eq!(cat.preview_info(&asset.id,true).await?.can_animate,animated);
        if animated {
            let response = cat.read_media(&asset.id,true,None).await?;
            assert_eq!(response.content_type,"image/png");
            assert_eq!(response.data,bytes);
            let paused = cat.read_media(&asset.id,false,None).await?;
            let decoder=image::codecs::png::PngDecoder::new(std::io::Cursor::new(paused.data))?;
            assert!(!decoder.is_apng()?);
        }
    }
    Ok(())
}
