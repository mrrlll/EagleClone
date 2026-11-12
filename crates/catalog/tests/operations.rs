use anyhow::Result;
use catalog::{
    collections::Collection,
    operations::{OperationRequest, OperationState},
    search::{Filter, SearchRequest},
    Catalog,
};
use std::path::{Path, PathBuf};
async fn fixture() -> Result<(tempfile::TempDir, Catalog, PathBuf, String)> {
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("原本.png");
    image::RgbaImage::new(20, 30).save(&source)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items[0].id.clone();
    cat.update(
        id.clone(),
        "表示名".into(),
        "元タグ".into(),
        "元メモ".into(),
        3,
    )
    .await?;
    Ok((dir, cat, source, id))
}
#[tokio::test]
async fn rename_move_confirm_and_keep_metadata() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "新しい名前.png".into(),
        })
        .await?;
    assert!(source.exists());
    let target = PathBuf::from(plan.items[0].target.as_ref().unwrap());
    assert!(!target.exists());
    let result = cat.execute_operation(&plan.id).await?;
    assert_eq!(result.state, OperationState::Completed);
    assert!(!source.exists());
    assert!(target.exists());
    let asset = cat.asset(&id).await?;
    assert_eq!(asset.tags, "元タグ");
    assert_eq!(asset.note, "元メモ");
    assert_eq!(asset.name, "表示名");
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    let destination = dir.path().join("移動先");
    std::fs::create_dir(&destination)?;
    let plan = cat
        .plan_operation(OperationRequest::Move {
            asset_ids: vec![id.clone()],
            directory: destination.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    assert!(!target.exists());
    assert!(destination.join("新しい名前.png").exists());
    assert_eq!(cat.asset(&id).await?.rating, 3);
    Ok(())
}
#[tokio::test]
async fn no_overwrite_and_revalidate_changes() -> Result<()> {
    let (_dir, cat, source, id) = fixture().await?;
    let original = std::fs::read(&source)?;
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "衝突.png".into(),
        })
        .await?;
    let collision = PathBuf::from(plan.items[0].target.as_ref().unwrap());
    std::fs::write(&collision, b"existing")?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert_eq!(std::fs::read(&source)?, original);
    assert_eq!(std::fs::read(&collision)?, b"existing");
    cat.cancel_operation(&plan.id).await?;
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "変更後.png".into(),
        })
        .await?;
    image::RgbaImage::new(60, 70).save(&source)?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert!(source.exists());
    assert!(!Path::new(plan.items[0].target.as_ref().unwrap()).exists());
    for filename in [
        "../escape.png",
        "CON.png",
        "x?.png",
        "trailing.png ",
        "wrong.exe",
    ] {
        assert!(cat
            .plan_operation(OperationRequest::Rename {
                asset_id: id.clone(),
                filename: filename.into()
            })
            .await
            .is_err());
    }
    Ok(())
}
#[tokio::test]
async fn unicode_long_path_and_case_rename() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut folder = dir.path().to_path_buf();
    for _ in 0..5 {
        folder = folder.join("日本語と画像の保存先abcdefghijklmnopqrstuvwxyz");
    }
    std::fs::create_dir_all(&folder)?;
    let source = folder.join("画像🌸.png");
    image::RgbaImage::new(12, 14).save(&source)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items[0].id.clone();
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "画像🌸.PNG".into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    assert!(cat.asset(&id).await?.path.ends_with("画像🌸.PNG"));
    Ok(())
}
#[tokio::test]
async fn recover_interrupted_native_move() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "復旧.png".into(),
        })
        .await?;
    sqlx::query("UPDATE operations SET state='executing' WHERE id=?")
        .bind(&plan.id)
        .execute(&cat.db)
        .await?;
    sqlx::query("UPDATE operation_items SET payload=json_set(payload,'$.public.state','executing') WHERE operation_id=?").bind(&plan.id).execute(&cat.db).await?;
    std::fs::rename(source, plan.items[0].target.as_ref().unwrap())?;
    cat.db.close().await;
    let reopened = Catalog::open(&dir.path().join("data")).await?;
    assert_eq!(
        reopened.operation(&plan.id).await?.state,
        OperationState::Completed
    );
    assert!(reopened.asset(&id).await?.path.ends_with("復旧.png"));
    assert_eq!(reopened.asset(&id).await?.note, "元メモ");
    Ok(())
}
#[tokio::test]
async fn relink_merges_registered_metadata_and_collections() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let original_collection = cat
        .save_collection(Collection {
            id: "".into(),
            name: "元の分類".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    cat.assign_collection(original_collection.id.clone(), vec![id.clone()], false)
        .await?;
    let target = dir.path().join("外部移動.png");
    std::fs::copy(&source, &target)?;
    std::fs::remove_file(&source)?;
    // Registering a new physical copy creates a distinct entry, as on a cross-volume external move.
    cat.register(vec![target.to_string_lossy().into()]).await?;
    let target_asset = cat.query("外部移動".into(), 0, None).await?.items.remove(0);
    assert_ne!(target_asset.id, id);
    cat.update(
        target_asset.id.clone(),
        "移動先の表示名".into(),
        "新タグ".into(),
        "新メモ".into(),
        5,
    )
    .await?;
    let new_collection = cat
        .save_collection(Collection {
            id: "".into(),
            name: "先の分類".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    let retired_plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: target_asset.id.clone(),
            filename: "retired.png".into(),
        })
        .await?;
    cat.assign_collection(new_collection.id.clone(), vec![target_asset.id], false)
        .await?;
    let plan = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: id.clone(),
            path: target.to_string_lossy().into(),
        })
        .await?;
    assert!(plan.items[0].message.is_some());
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    let asset = cat.asset(&id).await?;
    assert!(asset.tags.contains("元タグ") && asset.tags.contains("新タグ"));
    assert!(asset.note.contains("元メモ") && asset.note.contains("新メモ"));
    assert_eq!(asset.rating, 5);
    assert_eq!(asset.name, "表示名");
    assert_eq!(cat.query("".into(), 0, None).await?.total, 1);
    assert!(target.exists());
    assert_eq!(
        cat.execute_operation(&retired_plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert!(target.exists());
    assert!(!target.parent().unwrap().join("retired.png").exists());
    for collection in [original_collection, new_collection] {
        assert_eq!(
            cat.search(SearchRequest {
                filter: Filter::Collection { id: collection.id },
                ..Default::default()
            })
            .await?
            .total,
            1
        );
    }
    Ok(())
}

#[tokio::test]
async fn relink_preserves_a_directory_at_the_former_image_path() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let target = dir.path().join("再指定.png");
    std::fs::copy(&source, &target)?;
    let bytes = std::fs::read(&target)?;
    std::fs::remove_file(&source)?;
    std::fs::create_dir(&source)?;
    let sentinel = source.join("変更しない.txt");
    std::fs::write(&sentinel, b"keep directory contents")?;
    cat.rescan().await?;
    assert!(cat.asset(&id).await?.missing);
    let plan = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: id.clone(),
            path: target.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    let asset = cat.asset(&id).await?;
    assert!(!asset.missing);
    assert_eq!(Path::new(&asset.path), target.canonicalize()?);
    assert_eq!(asset.tags, "元タグ");
    assert_eq!(asset.note, "元メモ");
    assert_eq!(std::fs::read(&target)?, bytes);
    assert_eq!(std::fs::read(&sentinel)?, b"keep directory contents");
    assert!(source.is_dir());
    Ok(())
}

#[tokio::test]
async fn relink_rechecks_a_file_restored_after_directory_confirmation() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let target = dir.path().join("再指定.png");
    std::fs::copy(&source, &target)?;
    let bytes = std::fs::read(&target)?;
    std::fs::remove_file(&source)?;
    std::fs::create_dir(&source)?;
    let plan = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: id.clone(),
            path: target.to_string_lossy().into(),
        })
        .await?;
    std::fs::remove_dir(&source)?;
    std::fs::copy(&target, &source)?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert_eq!(
        Path::new(&cat.asset(&id).await?.path),
        source.canonicalize()?
    );
    assert_eq!(cat.asset(&id).await?.tags, "元タグ");
    assert_eq!(std::fs::read(&source)?, bytes);
    assert_eq!(std::fs::read(&target)?, bytes);
    assert!(cat
        .plan_operation(OperationRequest::Relink {
            asset_id: id,
            path: target.to_string_lossy().into(),
        })
        .await
        .is_err());
    Ok(())
}
#[cfg(windows)]
#[tokio::test]
async fn locked_original_is_preserved() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let (_dir, cat, source, id) = fixture().await?;
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id,
            filename: "使用中.png".into(),
        })
        .await?;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&source)?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert!(source.exists());
    drop(lock);
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn an_unobserved_replacement_cannot_be_operated_as_the_original() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let moved = dir.path().join("unobserved-move.png");
    std::fs::rename(&source, &moved)?;
    image::RgbaImage::new(19, 23).save(&source)?;
    let replacement = std::fs::read(&source)?;
    assert!(cat
        .plan_operation(OperationRequest::Trash {
            asset_ids: vec![id.clone()]
        })
        .await
        .is_err());
    assert!(cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "wrong.png".into()
        })
        .await
        .is_err());
    assert_eq!(std::fs::read(&source)?, replacement);
    assert!(moved.exists());
    assert_eq!(cat.asset(&id).await?.note, "元メモ");
    Ok(())
}
#[cfg(windows)]
#[tokio::test]
async fn real_recycle_and_restore_fixture_only() -> Result<()> {
    let (dir, cat, source, id) = fixture().await?;
    let name = source.file_name().unwrap().to_os_string();
    let parent = dir.path().canonicalize()?;
    let plan = cat
        .plan_operation(OperationRequest::Trash {
            asset_ids: vec![id.clone()],
        })
        .await?;
    let result = cat.execute_operation(&plan.id).await?;
    assert_eq!(
        result.state,
        OperationState::Completed,
        "{:?}",
        result.items
    );
    assert!(!source.exists());
    assert!(cat.asset(&id).await?.missing);
    // Always restore the owned fixture before checking recovery behavior, even
    // if the rescan follows an unexpected location or reports an error.
    let after_rescan = cat.rescan().await;
    let trashed_reference = cat.asset(&id).await;
    tokio::task::spawn_blocking(move || -> Result<()> {
        let own: Vec<_> = trash::os_limited::list()?
            .into_iter()
            .filter(|item| {
                item.name == name
                    && item.original_parent.canonicalize().ok().as_ref() == Some(&parent)
            })
            .collect();
        anyhow::ensure!(own.len() == 1, "テスト用ファイルがごみ箱に見つかりません");
        trash::os_limited::restore_all(own)?;
        Ok(())
    })
    .await??;
    assert!(source.exists());
    after_rescan?;
    let trashed_reference = trashed_reference?;
    assert!(
        trashed_reference.missing,
        "a file in the recycle bin must remain missing: {}",
        trashed_reference.path
    );
    cat.register(vec![source.to_string_lossy().into()]).await?;
    assert!(!cat.asset(&id).await?.missing);
    assert_eq!(cat.asset(&id).await?.note, "元メモ");
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn a_recycled_source_folder_stays_missing_until_restored() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp
        .path()
        .join(format!("eagleclone-recycle-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root)?;
    image::RgbaImage::new(21, 34).save(root.join("復元.png"))?;
    let cat = Catalog::open(&temp.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let original = cat.query("復元".into(), 0, None).await?.items.remove(0);
    cat.update(
        original.id.clone(),
        original.name,
        "保持するタグ".into(),
        "保持するメモ".into(),
        4,
    )
    .await?;
    let before: String = sqlx::query_scalar("SELECT path FROM sources")
        .fetch_one(&cat.db)
        .await?;
    let deleted = root.clone();
    tokio::task::spawn_blocking(move || trash::delete(deleted)).await??;
    let scan = cat.rescan().await;
    let missing = cat.asset(&original.id).await;
    let source_after: Result<String, _> = sqlx::query_scalar("SELECT path FROM sources")
        .fetch_one(&cat.db)
        .await;
    let name = root.file_name().unwrap().to_os_string();
    let parent = temp.path().canonicalize()?;
    tokio::task::spawn_blocking(move || -> Result<()> {
        let own: Vec<_> = trash::os_limited::list()?
            .into_iter()
            .filter(|item| {
                item.name == name
                    && item.original_parent.canonicalize().ok().as_ref() == Some(&parent)
            })
            .collect();
        anyhow::ensure!(own.len() == 1, "テスト用フォルダがごみ箱に見つかりません");
        trash::os_limited::restore_all(own)?;
        Ok(())
    })
    .await??;
    // Only assert the captured state after the fixture has been restored.
    scan?;
    assert!(missing?.missing);
    assert_eq!(source_after?, before);
    cat.rescan().await?;
    let restored = cat.asset(&original.id).await?;
    assert!(!restored.missing);
    assert_eq!(restored.tags, "保持するタグ");
    assert_eq!(restored.note, "保持するメモ");
    assert_eq!(restored.rating, 4);
    assert_eq!(restored.width, 21);
    Ok(())
}
