#![cfg(windows)]
use anyhow::Result;
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    watch, Catalog,
};
use std::os::windows::fs::OpenOptionsExt;
use std::{path::Path, sync::Arc, time::Duration};
use windows_sys::Win32::{
    Foundation::GENERIC_READ,
    Storage::FileSystem::{
        DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
};

fn hold_delete_access(path: &Path, directory: bool) -> Result<std::fs::File> {
    Ok(std::fs::OpenOptions::new()
        .access_mode(GENERIC_READ | DELETE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(if directory {
            FILE_FLAG_BACKUP_SEMANTICS
        } else {
            0
        })
        .open(path)?)
}
async fn terminal(manager: &JobManager, id: &str) -> Result<catalog::jobs::JobInfo> {
    Ok(tokio::time::timeout(Duration::from_secs(25), async {
        loop {
            let job = manager.list().into_iter().find(|job| job.id == id).unwrap();
            if job.state.terminal() {
                break job;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await?)
}
async fn has_image(cat: &Catalog, name: &str) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let items = cat.query(name.into(), 0, None).await.unwrap().items;
            if items.iter().any(|a| !a.missing && a.thumbnail.is_some()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;
    Ok(())
}

#[tokio::test]
async fn a_locked_source_does_not_stop_registration_or_another_native_watch() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let bad = dir.path().join("問題の登録先");
    std::fs::create_dir(&bad)?;
    image::RgbImage::new(20, 30).save(bad.join("保持.png"))?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![bad.to_string_lossy().into()]).await?;
    let original = cat.query("".into(), 0, None).await?.items.remove(0);
    cat.update(
        original.id.clone(),
        "保持".into(),
        "保持タグ".into(),
        "メモ".into(),
        3,
    )
    .await?;
    let moved = dir.path().join("移動先");
    std::fs::rename(&bad, &moved)?;
    let held = hold_delete_access(&moved, true)?;
    let good = dir.path().join("正常な登録先");
    std::fs::create_dir(&good)?;
    // A failure recovering the first root must not reject another registration.
    cat.register(vec![good.to_string_lossy().into()]).await?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let watcher = watch::start(manager.clone())?;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    image::RgbImage::new(12, 14).save(good.join("エラー中の追加.png"))?;
    has_image(&cat, "エラー中の追加").await?;
    assert_eq!(cat.asset(&original.id).await?.tags, "保持タグ");
    assert!(manager.list().iter().any(|job| job
        .failures
        .iter()
        .any(|failure| failure.path.contains("問題の登録先")
            || failure.message.contains("問題の登録先"))));
    drop(held);
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            if cat
                .sources()
                .await
                .unwrap()
                .iter()
                .any(|source| source.path == moved.canonicalize().unwrap().to_string_lossy())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;
    watcher.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn an_unconfirmable_image_does_not_stop_siblings_and_retry_preserves_tags() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("root");
    let outside = dir.path().join("outside");
    std::fs::create_dir(&root)?;
    std::fs::create_dir(&outside)?;
    let bad = root.join("a-bad.png");
    let good = root.join("m-good.png");
    image::RgbImage::new(20, 30).save(&bad)?;
    image::RgbImage::new(30, 40).save(&good)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let items = cat.query("".into(), 0, None).await?.items;
    let bad_id = items
        .iter()
        .find(|a| a.path.ends_with("a-bad.png"))
        .unwrap()
        .id
        .clone();
    let good_id = items
        .iter()
        .find(|a| a.path.ends_with("m-good.png"))
        .unwrap()
        .id
        .clone();
    cat.update(
        bad_id.clone(),
        "元の画像".into(),
        "保持タグ".into(),
        "元のメモ".into(),
        4,
    )
    .await?;
    let moved_bad = outside.join("a-bad.png");
    let moved_good = outside.join("m-good.png");
    std::fs::rename(&bad, &moved_bad)?;
    std::fs::rename(&good, &moved_good)?;
    image::RgbImage::new(40, 50).save(&bad)?;
    image::RgbImage::new(51, 61).save(root.join("z-new.png"))?;
    let held = hold_delete_access(&moved_bad, false)?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let id = manager.submit(JobRequest::Rescan)?;
    let failed = terminal(&manager, &id).await?;
    assert_eq!(failed.state, JobState::Failed);
    assert!(failed
        .failures
        .iter()
        .any(|failure| failure.path.contains("a-bad.png")));
    has_image(&cat, "z-new").await?;
    assert_eq!(
        cat.asset(&good_id).await?.path,
        moved_good.canonicalize()?.to_string_lossy()
    );
    assert!(cat.asset(&bad_id).await?.missing);
    assert_eq!(cat.asset(&bad_id).await?.tags, "保持タグ");
    assert!(cat.preview_info(&bad_id, true).await.is_err());
    drop(held);
    let retry = manager.retry(&id)?;
    assert_eq!(terminal(&manager, &retry).await?.state, JobState::Completed);
    assert_eq!(
        cat.asset(&bad_id).await?.path,
        moved_bad.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&bad_id).await?.tags, "保持タグ");
    let review = cat.link_reviews(0).await?.items.remove(0);
    assert_eq!(review.replacement.asset.tags, "");
    assert_eq!(review.previous.asset.id, bad_id);
    Ok(())
}

#[tokio::test]
async fn a_root_replaced_between_ticks_gets_a_new_recursive_watch_handle() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("root");
    std::fs::create_dir(&root)?;
    let original = root.join("original.png");
    image::RgbImage::new(20, 30).save(&original)?;
    let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let old_identity = cat.sources().await?[0].identity.clone();
    let manager = JobManager::new(cat.clone());
    let watcher = watch::start(manager.clone())?;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    // No await: the current-thread runtime cannot poll the watcher in this gap.
    std::fs::remove_file(&original)?;
    std::fs::remove_dir(&root)?;
    std::fs::create_dir(&root)?;
    let sub = root.join("sub");
    std::fs::create_dir(&sub)?;
    image::RgbImage::new(22, 33).save(sub.join("置換直後.png"))?;
    has_image(&cat, "置換直後").await?;
    assert_ne!(cat.sources().await?[0].identity, old_identity);
    tokio::time::sleep(Duration::from_millis(2500)).await;
    // This descendant is created after the replacement's rescans have settled.
    image::RgbImage::new(31, 41).save(sub.join("新ハンドルで受信.png"))?;
    has_image(&cat, "新ハンドルで受信").await?;
    watcher.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn a_small_change_does_not_inspect_an_unrelated_locked_reference() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("root");
    std::fs::create_dir(&root)?;
    let old = root.join("old.png");
    image::RgbImage::new(20, 30).save(&old)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let original = cat.query("".into(), 0, None).await?.items.remove(0);
    let moved = dir.path().join("moved.png");
    std::fs::rename(&old, &moved)?;
    let held = hold_delete_access(&moved, false)?;
    let added = root.join("only-this-change.png");
    image::RgbImage::new(31, 41).save(&added)?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let change = manager.submit(JobRequest::Changes {
        paths: vec![added.to_string_lossy().into()],
    })?;
    assert_eq!(
        terminal(&manager, &change).await?.state,
        JobState::Completed
    );
    has_image(&cat, "only-this-change").await?;
    assert_eq!(cat.asset(&original.id).await?.path, original.path);
    assert!(
        !cat.asset(&original.id).await?.missing,
        "an unrelated reference was inspected"
    );
    let affected = manager.submit(JobRequest::Changes {
        paths: vec![old.to_string_lossy().into()],
    })?;
    assert_eq!(terminal(&manager, &affected).await?.state, JobState::Failed);
    assert!(cat.asset(&original.id).await?.missing);
    drop(held);
    let retry = manager.retry(&affected)?;
    assert_eq!(terminal(&manager, &retry).await?.state, JobState::Completed);
    assert_eq!(
        cat.asset(&original.id).await?.path,
        moved.canonicalize()?.to_string_lossy()
    );
    Ok(())
}

#[tokio::test]
async fn a_directory_change_does_not_match_a_sibling_with_the_same_name_prefix() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("root");
    std::fs::create_dir(&root)?;
    let changed = root.join("片");
    let sibling = root.join("片面");
    std::fs::create_dir(&changed)?;
    std::fs::create_dir(&sibling)?;
    image::RgbImage::new(20, 30).save(changed.join("good.png"))?;
    let bad = sibling.join("bad.png");
    image::RgbImage::new(30, 40).save(&bad)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let good = cat.query("good.png".into(), 0, None).await?.items.remove(0);
    let bad_id = cat
        .query("bad.png".into(), 0, None)
        .await?
        .items
        .remove(0)
        .id;
    let moved_bad = dir.path().join("locked.png");
    std::fs::rename(&bad, &moved_bad)?;
    let held = hold_delete_access(&moved_bad, false)?;
    let moved = dir.path().join("moved");
    std::fs::rename(&changed, &moved)?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let id = manager.submit(JobRequest::Changes {
        paths: vec![changed.to_string_lossy().into()],
    })?;
    assert_eq!(terminal(&manager, &id).await?.state, JobState::Completed);
    assert_eq!(
        cat.asset(&good.id).await?.path,
        moved.join("good.png").canonicalize()?.to_string_lossy()
    );
    assert!(!cat.asset(&bad_id).await?.missing);
    drop(held);
    Ok(())
}

#[tokio::test]
async fn a_directory_replacing_an_image_path_is_not_an_available_image() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("root");
    std::fs::create_dir(&root)?;
    let old = root.join("old.png");
    image::RgbImage::new(20, 30).save(&old)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let original = cat.query("".into(), 0, None).await?.items.remove(0);
    std::fs::remove_file(&old)?;
    std::fs::create_dir(&old)?;
    image::RgbImage::new(31, 41).save(old.join("new.png"))?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let id = manager.submit(JobRequest::Changes {
        paths: vec![old.to_string_lossy().into()],
    })?;
    assert_eq!(terminal(&manager, &id).await?.state, JobState::Completed);
    assert!(cat.asset(&original.id).await?.missing);
    assert!(cat.preview_info(&original.id, true).await.is_err());
    has_image(&cat, "new.png").await?;
    Ok(())
}
