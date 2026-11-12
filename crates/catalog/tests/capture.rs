use anyhow::Result;
use catalog::{
    capture::{self, ClipboardFormat},
    Catalog,
};
use image::{DynamicImage, Rgba, RgbaImage};
use std::{path::Path, sync::Arc};

fn png() -> Result<Arc<Vec<u8>>> {
    let mut image = RgbaImage::new(3, 2);
    image.put_pixel(0, 0, Rgba([200, 10, 20, 128]));
    image.put_pixel(2, 1, Rgba([20, 70, 250, 255]));
    Ok(Arc::new(capture::encode_png(&DynamicImage::ImageRgba8(
        image,
    ))?))
}
#[tokio::test]
async fn capture_decoding_obeys_the_shared_two_worker_budget_even_after_cancellation() -> Result<()>
{
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Condvar, Mutex,
    };
    let temp = tempfile::tempdir()?;
    let cat = Arc::new(Catalog::open(&temp.path().join("library")).await?);
    let started = Arc::new(AtomicUsize::new(0));
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    struct Release(Arc<(Mutex<bool>, Condvar)>);
    impl Drop for Release {
        fn drop(&mut self) {
            *self.0 .0.lock().unwrap() = true;
            self.0 .1.notify_all();
        }
    }
    let _release_on_failure = Release(release.clone());
    let began: Arc<[AtomicBool; 3]> = Arc::new(std::array::from_fn(|_| AtomicBool::new(false)));
    let mut tasks = vec![];
    for index in 0..3 {
        let cat = cat.clone();
        let started = started.clone();
        let release = release.clone();
        let began = began.clone();
        tasks.push(tokio::spawn(async move {
            cat.read_capture_image(move || {
                began[index].store(true, Ordering::SeqCst);
                started.fetch_add(1, Ordering::SeqCst);
                let (lock, wake) = &*release;
                let mut ready = lock.lock().unwrap();
                while !*ready {
                    ready = wake.wait(ready).unwrap();
                }
                Ok(vec![1])
            })
            .await
        }));
    }
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while started.load(Ordering::SeqCst) != 2 {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await?;
    let cancelled = began
        .iter()
        .position(|flag| flag.load(Ordering::SeqCst))
        .unwrap();
    tasks[cancelled].abort();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    let count = started.load(Ordering::SeqCst);
    // Release before asserting, so a failure cannot strand blocking workers.
    *release.0.lock().unwrap() = true;
    release.1.notify_all();
    assert_eq!(
        count, 2,
        "aborting the awaiter must not release a live decoder's slot"
    );
    for (index, task) in tasks.into_iter().enumerate() {
        if index != cancelled {
            assert_eq!(task.await??, vec![1]);
        }
    }
    Ok(())
}
#[test]
fn png_clipboard_preserves_alpha_and_rejects_invalid_images() -> Result<()> {
    let png = png()?;
    let decoded = capture::decode_clipboard(&png, ClipboardFormat::Png)?.to_rgba8();
    assert_eq!(decoded.dimensions(), (3, 2));
    assert_eq!(decoded.get_pixel(0, 0).0, [200, 10, 20, 128]);
    assert_eq!(decoded.get_pixel(1, 0).0, [0, 0, 0, 0]);
    let draft = capture::clipboard_draft(&png)?;
    assert_eq!((draft.width, draft.height), (3, 2));
    assert!(capture::decode_clipboard(b"broken", ClipboardFormat::Png).is_err());
    assert!(capture::decode_clipboard(&png[..24], ClipboardFormat::Png).is_err());
    Ok(())
}
fn dib(width: i32, height: i32) -> Vec<u8> {
    let mut bytes = vec![0; 40];
    bytes[0..4].copy_from_slice(&40u32.to_le_bytes());
    bytes[4..8].copy_from_slice(&width.to_le_bytes());
    bytes[8..12].copy_from_slice(&height.to_le_bytes());
    bytes[12..14].copy_from_slice(&1u16.to_le_bytes());
    bytes[14..16].copy_from_slice(&24u16.to_le_bytes());
    bytes
}
#[test]
fn dib_clipboard_handles_padding_bottom_up_and_top_down_and_size_limits() -> Result<()> {
    for height in [2, -2] {
        let mut bytes = dib(1, height);
        let red = [0, 0, 255, 0];
        let blue = [255, 0, 0, 0];
        bytes.extend_from_slice(if height > 0 { &blue } else { &red });
        bytes.extend_from_slice(if height > 0 { &red } else { &blue });
        let image = capture::decode_clipboard(&bytes, ClipboardFormat::Dib)?.to_rgba8();
        assert_eq!(image.dimensions(), (1, 2));
        assert_eq!(image.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(image.get_pixel(0, 1).0, [0, 0, 255, 255]);
    }
    assert!(capture::decode_clipboard(&dib(100_000, 100_000), ClipboardFormat::Dib).is_err());
    assert!(capture::decode_clipboard(&dib(1, 1), ClipboardFormat::Dib).is_err());
    Ok(())
}
#[test]
fn dibv5_alpha_masks_preserve_transparency() -> Result<()> {
    let mut bytes = dib(1, -1);
    bytes.resize(124, 0);
    bytes[..4].copy_from_slice(&124u32.to_le_bytes());
    bytes[14..16].copy_from_slice(&32u16.to_le_bytes());
    bytes[16..20].copy_from_slice(&3u32.to_le_bytes()); // BI_BITFIELDS
    for (offset, mask) in [
        (40, 0x00ff0000u32),
        (44, 0x0000ff00),
        (48, 0x000000ff),
        (52, 0xff000000),
    ] {
        bytes[offset..offset + 4].copy_from_slice(&mask.to_le_bytes());
    }
    bytes[56..60].copy_from_slice(&0x73524742u32.to_le_bytes()); // LCS_sRGB
    bytes.extend_from_slice(&[30, 20, 10, 128]);
    let image = capture::decode_clipboard(&bytes, ClipboardFormat::Dib)?.to_rgba8();
    assert_eq!(image.get_pixel(0, 0).0, [10, 20, 30, 128]);
    Ok(())
}
async fn interrupt(cat: &Catalog, path: &Path) -> Result<()> {
    sqlx::raw_sql("CREATE TRIGGER test_capture_failure BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT,'fixture registration interruption'); END;").execute(&cat.db).await?;
    assert!(cat
        .save_capture_png(path, png()?)
        .await
        .unwrap_err()
        .to_string()
        .contains("未完了"));
    sqlx::raw_sql("DROP TRIGGER test_capture_failure")
        .execute(&cat.db)
        .await?;
    Ok(())
}
#[tokio::test]
async fn save_new_png_with_japanese_path_never_overwrites_and_can_generate_thumbnail() -> Result<()>
{
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("貼り付け画像😀.png");
    let cat = Catalog::open(&temp.path().join("library")).await?;
    let bytes = png()?;
    let saved = cat.save_capture_png(&path, bytes.clone()).await?;
    assert_eq!(std::fs::read(&path)?, *bytes);
    cat.register(vec![path.to_string_lossy().into()]).await?;
    let asset = cat.asset(&saved.id).await?;
    assert_eq!((asset.width, asset.height), (3, 2));
    assert!(asset.thumbnail.is_some());
    cat.update(
        saved.id.clone(),
        "名前".into(),
        "タグ".into(),
        "メモ".into(),
        4,
    )
    .await?;
    assert!(cat.save_capture_png(&path, bytes.clone()).await.is_err());
    assert_eq!(std::fs::read(&path)?, *bytes);
    assert_eq!(cat.asset(&saved.id).await?.tags, "タグ");
    assert!(cat
        .save_capture_png(&temp.path().join("bad.jpg"), bytes.clone())
        .await
        .is_err());
    assert!(cat
        .save_capture_png(&cat.directory.join("not-original.png"), bytes.clone())
        .await
        .is_err());
    assert!(cat.recover_captures().await?.paths.is_empty());
    Ok(())
}
#[tokio::test]
async fn capture_publication_and_registration_recover_across_restart() -> Result<()> {
    for boundary in [
        "before-publication",
        "after-publication",
        "after-registration",
    ] {
        let temp = tempfile::tempdir()?;
        let directory = temp.path().join("library");
        let path = temp.path().join("saved.png");
        let cat = Catalog::open(&directory).await?;
        interrupt(&cat, &path).await?;
        let bytes = std::fs::read(&path)?;
        let mut previous = None;
        if boundary == "before-publication" {
            let record = std::fs::read_dir(directory.join("capture-inbox"))?
                .next()
                .unwrap()?
                .path();
            let id = record.file_stem().unwrap().to_string_lossy();
            std::fs::rename(
                &path,
                temp.path().join(format!(".eagleclone-{id}.png.partial")),
            )?;
        }
        if boundary == "after-registration" {
            cat.register(vec![path.to_string_lossy().into()]).await?;
            let asset = cat.query("".into(), 0, None).await?.items.remove(0);
            cat.update(
                asset.id.clone(),
                "保持".into(),
                "タグ".into(),
                "メモ".into(),
                3,
            )
            .await?;
            previous = Some(asset.id);
            for entry in std::fs::read_dir(temp.path())? {
                let entry = entry?;
                if entry.file_name().to_string_lossy().ends_with(".partial") {
                    std::fs::remove_file(entry.path())?;
                }
            }
        }
        cat.db.close().await;
        let reopened = Catalog::open(&directory).await?;
        let report = reopened.recover_captures().await?;
        assert!(
            report.warnings.is_empty(),
            "{boundary}: {:?}",
            report.warnings
        );
        assert_eq!(report.paths.len(), 1);
        assert_eq!(std::fs::read(&path)?, bytes);
        assert_eq!(reopened.query("".into(), 0, None).await?.total, 1);
        if let Some(id) = previous {
            assert_eq!(reopened.asset(&id).await?.tags, "タグ");
        }
        assert!(reopened.recover_captures().await?.paths.is_empty());
        assert_eq!(
            std::fs::read_dir(directory.join("capture-inbox"))?.count(),
            0
        );
    }
    Ok(())
}
#[tokio::test]
async fn interrupted_capture_rejects_changed_destination_and_keeps_both_files() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    let path = temp.path().join("saved.png");
    interrupt(&cat, &path).await?;
    std::fs::rename(&path, temp.path().join("previous.png"))?;
    image::RgbImage::new(9, 8).save(&path)?;
    let replacement = std::fs::read(&path)?;
    let report = cat.recover_captures().await?;
    assert_eq!(report.warnings.len(), 1);
    assert!(report.paths.is_empty());
    assert_eq!(cat.query("".into(), 0, None).await?.total, 0);
    assert_eq!(std::fs::read(path)?, replacement);
    assert_eq!(std::fs::read(temp.path().join("previous.png"))?, *png()?);
    Ok(())
}
fn receipt_path(cat: &Catalog) -> Result<std::path::PathBuf> {
    Ok(std::fs::read_dir(cat.directory.join("capture-inbox"))?
        .find_map(|entry| {
            entry
                .ok()
                .filter(|e| e.path().extension().is_some_and(|s| s == "json"))
        })
        .unwrap()
        .path())
}
#[tokio::test]
async fn externally_moved_pending_capture_keeps_its_actual_location_and_metadata() -> Result<()> {
    for move_parent in [false, true] {
        let temp = tempfile::tempdir()?;
        let directory = temp.path().join("library");
        let originals = temp.path().join("originals");
        std::fs::create_dir(&originals)?;
        let path = originals.join("saved.png");
        let cat = Catalog::open(&directory).await?;
        interrupt(&cat, &path).await?;
        cat.register(vec![path.to_string_lossy().into()]).await?;
        let asset = cat.query("".into(), 0, None).await?.items.remove(0);
        cat.update(
            asset.id.clone(),
            "保持".into(),
            "タグ".into(),
            "メモ".into(),
            4,
        )
        .await?;
        let moved = if move_parent {
            let moved = temp.path().join("移動したフォルダ😀");
            std::fs::rename(&originals, &moved)?;
            moved.join("saved.png")
        } else {
            let moved = originals.join("改名した画像😀.png");
            std::fs::rename(&path, &moved)?;
            moved
        };
        cat.db.close().await;
        let reopened = Catalog::open(&directory).await?;
        let report = reopened.recover_captures().await?;
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
        assert_eq!(
            report.paths,
            vec![moved.canonicalize()?.to_string_lossy().to_string()]
        );
        assert!(!path.exists(), "never recreate the retired capture path");
        assert_eq!(std::fs::read(moved)?, *png()?);
        assert_eq!(reopened.query("".into(), 0, None).await?.total, 1);
        assert_eq!(reopened.asset(&asset.id).await?.tags, "タグ");
    }
    Ok(())
}
#[tokio::test]
async fn staged_capture_follows_a_moved_parent_before_publication() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let originals = temp.path().join("originals");
    std::fs::create_dir(&originals)?;
    let path = originals.join("saved.png");
    let cat = Catalog::open(&temp.path().join("library")).await?;
    interrupt(&cat, &path).await?;
    let record = receipt_path(&cat)?;
    let id = record.file_stem().unwrap().to_string_lossy();
    std::fs::rename(
        &path,
        originals.join(format!(".eagleclone-{id}.png.partial")),
    )?;
    let moved = temp.path().join("moved");
    std::fs::rename(&originals, &moved)?;
    let report = cat.recover_captures().await?;
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);
    assert_eq!(std::fs::read(moved.join("saved.png"))?, *png()?);
    assert!(!originals.exists());
    Ok(())
}
#[tokio::test]
async fn legacy_unpublished_capture_requires_confirmation_and_record_forgetting_keeps_images(
) -> Result<()> {
    let temp = tempfile::tempdir()?;
    let cat = Catalog::open(&temp.path().join("library")).await?;
    let path = temp.path().join("saved.png");
    interrupt(&cat, &path).await?;
    let record = receipt_path(&cat)?;
    let key = record.file_stem().unwrap().to_string_lossy().to_string();
    let stage = temp.path().join(format!(".eagleclone-{key}.png.partial"));
    std::fs::rename(&path, &stage)?;
    let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(&record)?)?;
    value.as_object_mut().unwrap().remove("atomic_publish");
    std::fs::write(&record, serde_json::to_vec(&value)?)?;
    assert!(cat.pending_capture_records().await?[0].confirm_legacy);
    assert_eq!(cat.recover_captures().await?.warnings.len(), 1);
    assert!(!path.exists());
    assert!(cat.retry_capture_record(&key, false).await.is_err());
    cat.retry_capture_record(&key, true).await?;
    assert_eq!(std::fs::read(&path)?, *png()?);
    assert!(!stage.exists());
    assert!(cat.pending_capture_records().await?.is_empty());
    let bad = cat.directory.join("capture-inbox/broken.json");
    std::fs::write(&bad, "not json")?;
    assert!(cat.pending_capture_records().await?[0].error.is_some());
    assert!(cat.forget_capture_record("../elsewhere").await.is_err());
    cat.forget_capture_record("broken").await?;
    assert_eq!(std::fs::read(&path)?, *png()?);
    // Forgetting an unpublished capture must retain its only PNG copy too.
    let second = temp.path().join("second.png");
    interrupt(&cat, &second).await?;
    let record = receipt_path(&cat)?;
    let key = record.file_stem().unwrap().to_string_lossy().to_string();
    let stage = temp.path().join(format!(".eagleclone-{key}.png.partial"));
    std::fs::rename(&second, &stage)?;
    cat.forget_capture_record(&key).await?;
    assert_eq!(std::fs::read(&stage)?, *png()?);
    assert!(cat.pending_capture_records().await?.is_empty());
    Ok(())
}
