#![cfg(windows)]
use anyhow::Result;
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    linking::LinkChoice,
    Catalog,
};
use std::{path::PathBuf, sync::Arc, time::Duration};

async fn fixture() -> Result<(tempfile::TempDir, Catalog, PathBuf, PathBuf, String)> {
    let dir = tempfile::tempdir()?;
    let watched = dir.path().join("監視内📷");
    let outside = dir.path().join("監視の外");
    std::fs::create_dir_all(&watched)?;
    std::fs::create_dir_all(&outside)?;
    let original = watched.join("元の画像.png");
    let moved = outside.join("外部改名.png");
    image::RgbImage::from_pixel(20, 30, image::Rgb([10, 40, 200])).save(&original)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![watched.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items.remove(0).id;
    cat.update(
        id.clone(),
        "表示名".into(),
        "保持タグ".into(),
        "元メモ".into(),
        4,
    )
    .await?;
    Ok((dir, cat, original, moved, id))
}

async fn finished(manager: &JobManager, id: &str) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let job = manager.list().into_iter().find(|job| job.id == id).unwrap();
            if job.state.terminal() {
                assert_eq!(job.state, JobState::Completed, "{:?}", job.failures);
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    Ok(())
}

#[tokio::test]
async fn individually_registered_old_locations_remain_watched_and_are_rescanned_offline(
) -> Result<()> {
    let temp = tempfile::tempdir()?;
    let before = temp.path().join("before");
    let after = temp.path().join("after");
    std::fs::create_dir(&before)?;
    std::fs::create_dir(&after)?;
    let old = before.join("元の参照.png");
    let moved = after.join("外部で移動.png");
    image::RgbaImage::new(23, 37).save(&old)?;
    let cat = Arc::new(Catalog::open(&temp.path().join("data")).await?);
    cat.register(vec![old.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items.remove(0).id;
    cat.update(
        id.clone(),
        "元の表示名".into(),
        "元のタグ".into(),
        "元のメモ".into(),
        4,
    )
    .await?;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM sources")
            .fetch_one(&cat.db)
            .await?,
        0
    );
    std::fs::rename(&old, &moved)?;
    cat.rescan().await?;
    assert_eq!(
        cat.asset(&id).await?.path,
        moved.canonicalize()?.to_string_lossy()
    );
    let manager = JobManager::new(cat.clone());
    let watcher = catalog::watch::start(manager.clone())?;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    image::RgbaImage::new(12, 15).save(before.join("無関係.png"))?;
    image::RgbaImage::new(41, 59).save(&old)?;
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if cat.link_review_count().await.unwrap() == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    })
    .await?;
    watcher.shutdown().await;
    assert_eq!(cat.query("無関係".into(), 0, None).await?.total, 0);
    assert_eq!(cat.asset(&id).await?.tags, "元のタグ");
    let review = cat.link_reviews(0).await?.items.remove(0);
    assert_eq!(review.replacement.asset.tags, "");
    cat.resolve_link_review(review, LinkChoice::KeepRenamed)
        .await?;

    let moved_again = after.join("さらに移動.png");
    std::fs::rename(&moved, &moved_again)?;
    cat.rescan().await?;
    image::RgbaImage::new(31, 47).save(&moved)?;
    let job = manager.submit(JobRequest::Rescan)?;
    finished(&manager, &job).await?;
    assert_eq!(cat.link_review_count().await?, 1);
    let review = cat.link_reviews(0).await?.items.remove(0);
    assert_eq!(
        review.replacement.asset.path,
        moved.canonicalize()?.to_string_lossy()
    );
    assert_eq!(review.replacement.asset.tags, "");
    cat.resolve_link_review(review, LinkChoice::KeepRenamed)
        .await?;
    assert_eq!(
        cat.asset(&id).await?.path,
        moved_again.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&id).await?.note, "元のメモ");

    // An exact image reference never grants recursive registration of an
    // unrelated directory that later occupies the image's old filename.
    std::fs::remove_file(&moved)?;
    std::fs::create_dir(&moved)?;
    image::RgbaImage::new(8, 9).save(moved.join("登録しない.png"))?;
    let job = manager.submit(JobRequest::Rescan)?;
    finished(&manager, &job).await?;
    cat.rescan().await?;
    assert_eq!(cat.query("登録しない".into(), 0, None).await?.total, 0);
    Ok(())
}

#[tokio::test]
async fn offline_move_outside_watched_roots_preserves_reference_after_rescan() -> Result<()> {
    let (dir, cat, old, moved, id) = fixture().await?;
    let bytes = std::fs::read(&old)?;
    cat.db.close().await;
    drop(cat);
    std::fs::rename(&old, &moved)?;
    let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
    let manager = JobManager::new(cat.clone());
    let job = manager.submit(JobRequest::Rescan)?;
    finished(&manager, &job).await?;
    let asset = cat.asset(&id).await?;
    assert_eq!(asset.path, moved.canonicalize()?.to_string_lossy());
    assert_eq!(
        (&*asset.name, &*asset.tags, &*asset.note, asset.rating),
        ("表示名", "保持タグ", "元メモ", 4)
    );
    assert!(!asset.missing);
    assert_eq!(cat.query("".into(), 0, None).await?.total, 1);
    assert_eq!(std::fs::read(&moved)?, bytes);
    assert!(!old.exists());
    assert_eq!(cat.link_review_count().await?, 0);
    Ok(())
}

#[tokio::test]
async fn offline_path_reuse_requires_user_choice_for_both_destinations() -> Result<()> {
    for choice in [LinkChoice::KeepRenamed, LinkChoice::UseReplacement] {
        let (dir, cat, old, moved, id) = fixture().await?;
        let bytes = std::fs::read(&old)?;
        cat.db.close().await;
        drop(cat);
        std::fs::rename(&old, &moved)?;
        image::RgbImage::from_pixel(40, 50, image::Rgb([200, 30, 10])).save(&old)?;
        let replacement = std::fs::read(&old)?;
        let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
        let manager = JobManager::new(cat.clone());
        let job = manager.submit(JobRequest::Rescan)?;
        finished(&manager, &job).await?;
        let review = cat.link_reviews(0).await?.items.remove(0);
        assert_eq!(review.previous.asset.id, id);
        assert_eq!(
            review.previous.asset.path,
            moved.canonicalize()?.to_string_lossy()
        );
        assert_eq!(review.previous.asset.tags, "保持タグ");
        assert_eq!(review.replacement.asset.tags, "");
        let use_replacement = matches!(choice, LinkChoice::UseReplacement);
        cat.resolve_link_review(review, choice).await?;
        let expected = if use_replacement { &old } else { &moved };
        assert_eq!(
            cat.asset(&id).await?.path,
            expected.canonicalize()?.to_string_lossy()
        );
        assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
        assert_eq!(cat.query("".into(), 0, None).await?.total, 2);
        assert_eq!(std::fs::read(&moved)?, bytes);
        assert_eq!(std::fs::read(&old)?, replacement);
    }
    Ok(())
}

#[tokio::test]
async fn either_registration_order_preserves_the_original_and_requests_review() -> Result<()> {
    for moved_first in [false, true] {
        let (_dir, cat, old, moved, id) = fixture().await?;
        std::fs::rename(&old, &moved)?;
        image::RgbImage::new(40, 50).save(&old)?;
        let paths = if moved_first {
            vec![&moved, &old]
        } else {
            vec![&old, &moved]
        };
        cat.register(
            paths
                .into_iter()
                .map(|p| p.to_string_lossy().into())
                .collect(),
        )
        .await?;
        assert_eq!(
            cat.asset(&id).await?.path,
            moved.canonicalize()?.to_string_lossy()
        );
        assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
        assert_eq!(cat.link_review_count().await?, 1);
        assert_eq!(cat.query("".into(), 0, None).await?.total, 2);
    }
    Ok(())
}

#[tokio::test]
async fn a_change_at_the_missing_old_path_also_refreshes_the_located_file() -> Result<()> {
    let (_dir, cat, old, moved, id) = fixture().await?;
    std::fs::rename(&old, &moved)?;
    image::RgbImage::new(61, 47).save(&moved)?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let job = manager.submit(JobRequest::Changes {
        paths: vec![old.to_string_lossy().into()],
    })?;
    finished(&manager, &job).await?;
    let asset = cat.asset(&id).await?;
    assert_eq!(asset.path, moved.canonicalize()?.to_string_lossy());
    assert_eq!((asset.width, asset.height), (61, 47));
    assert_eq!(asset.tags, "保持タグ");
    assert!(!asset.missing);
    Ok(())
}

#[tokio::test]
async fn temporarily_unconfirmable_move_never_assigns_old_tags_to_the_replacement() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::{
        Foundation::GENERIC_READ,
        Storage::FileSystem::{DELETE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE},
    };
    let (_dir, cat, old, moved, id) = fixture().await?;
    let original_bytes = std::fs::read(&old)?;
    std::fs::rename(&old, &moved)?;
    image::RgbImage::new(40, 50).save(&old)?;
    let replacement_bytes = std::fs::read(&old)?;
    // An editor may keep DELETE access open. A metadata-only ID lookup works,
    // but a stable named handle cannot be obtained until the editor releases it.
    let held = std::fs::OpenOptions::new()
        .access_mode(GENERIC_READ | DELETE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(&moved)?;
    assert!(cat
        .register(vec![old.to_string_lossy().into()])
        .await
        .is_err());
    let unresolved = cat.asset(&id).await?;
    assert!(unresolved.missing);
    assert!(cat.preview_info(&id, true).await.is_err());
    assert_eq!(unresolved.tags, "保持タグ");
    assert_eq!(cat.query("".into(), 0, None).await?.total, 1);
    drop(held);
    cat.rescan().await?;
    assert_eq!(
        cat.asset(&id).await?.path,
        moved.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    assert_eq!(cat.link_review_count().await?, 1);
    assert_eq!(std::fs::read(&moved)?, original_bytes);
    assert_eq!(std::fs::read(&old)?, replacement_bytes);
    Ok(())
}
