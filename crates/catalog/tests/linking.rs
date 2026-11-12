use anyhow::Result;
use catalog::{
    collections::Collection,
    linking::{LinkChoice, LinkReview},
    search::{Filter, SearchRequest},
    Catalog,
};
use std::path::PathBuf;

async fn fixture() -> Result<(
    tempfile::TempDir,
    Catalog,
    PathBuf,
    PathBuf,
    String,
    LinkReview,
)> {
    let temp = tempfile::tempdir()?;
    let images = temp.path().join("日本語の画像");
    std::fs::create_dir(&images)?;
    let original = images.join("原本.png");
    let renamed = images.join("前の画像.png");
    image::RgbImage::from_pixel(20, 30, image::Rgb([20, 40, 200])).save(&original)?;
    let cat = Catalog::open(&temp.path().join("data")).await?;
    cat.register(vec![images.to_string_lossy().into()]).await?;
    let old = cat.search(SearchRequest::default()).await?.items.remove(0);
    cat.update(
        old.id.clone(),
        "表示名".into(),
        "保持タグ".into(),
        "元のメモ".into(),
        3,
    )
    .await?;
    std::fs::rename(&original, &renamed)?;
    // Deliberately finish one scan before the edited original reappears.
    cat.register(vec![renamed.to_string_lossy().into()]).await?;
    assert_eq!(
        cat.asset(&old.id).await?.path,
        renamed.canonicalize()?.to_string_lossy()
    );
    image::RgbImage::from_pixel(40, 50, image::Rgb([200, 40, 20])).save(&original)?;
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    let reviews = cat.link_reviews(0).await?;
    assert_eq!(reviews.total, 1);
    assert_eq!(cat.asset(&old.id).await?.tags, "保持タグ");
    assert_eq!(reviews.items[0].replacement.asset.tags, "");
    Ok((
        temp,
        cat,
        original,
        renamed,
        old.id,
        reviews.items.into_iter().next().unwrap(),
    ))
}
#[tokio::test]
async fn delayed_replacement_survives_restart_and_preserves_both_files_and_metadata() -> Result<()>
{
    let (temp, cat, original, renamed, id, review) = fixture().await?;
    let incoming = review.replacement.asset.id;
    cat.update(
        incoming.clone(),
        "編集後の表示名".into(),
        "追加タグ".into(),
        "編集後のメモ".into(),
        5,
    )
    .await?;
    let old_group = cat
        .save_collection(Collection {
            id: "".into(),
            name: "以前の分類".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    let new_group = cat
        .save_collection(Collection {
            id: "".into(),
            name: "新しい分類".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    cat.assign_collection(old_group.id.clone(), vec![id.clone()], false)
        .await?;
    cat.assign_collection(new_group.id.clone(), vec![incoming.clone()], false)
        .await?;
    let original_bytes = std::fs::read(&original)?;
    let renamed_bytes = std::fs::read(&renamed)?;
    drop(cat);
    let cat = Catalog::open(&temp.path().join("data")).await?;
    cat.register(vec![
        original.to_string_lossy().into(),
        renamed.to_string_lossy().into(),
    ])
    .await?;
    let review = cat.link_reviews(0).await?.items.remove(0);
    let adopted = cat
        .resolve_link_review(review.clone(), LinkChoice::UseReplacement)
        .await?;
    assert_eq!(adopted.id, id);
    assert_eq!(adopted.path, original.canonicalize()?.to_string_lossy());
    assert_eq!(adopted.name, "表示名");
    assert!(adopted.tags.contains("保持タグ") && adopted.tags.contains("追加タグ"));
    assert!(
        adopted.note.contains("元のメモ")
            && adopted.note.contains("編集後のメモ")
            && adopted.note.contains("編集後の表示名")
    );
    assert_eq!(adopted.rating, 5);
    assert_eq!((adopted.width, adopted.height), (40, 50));
    assert!(cat.asset(&incoming).await.is_err());
    for group in [old_group, new_group] {
        let page = cat
            .search(SearchRequest {
                filter: Filter::Collection { id: group.id },
                ..Default::default()
            })
            .await?;
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].id, id);
    }
    let page = cat.search(SearchRequest::default()).await?;
    assert_eq!(page.total, 2);
    let separate = page.items.iter().find(|a| a.id != id).unwrap();
    assert_eq!(separate.path, renamed.canonicalize()?.to_string_lossy());
    assert_eq!((separate.width, separate.height), (20, 30));
    assert_eq!(separate.tags, "");
    assert_eq!(separate.note, "");
    assert_eq!(std::fs::read(&original)?, original_bytes);
    assert_eq!(std::fs::read(&renamed)?, renamed_bytes);
    assert_eq!(cat.link_reviews(0).await?.total, 0);
    assert!(cat
        .resolve_link_review(review, LinkChoice::UseReplacement)
        .await
        .is_err());
    cat.register(vec![
        original.to_string_lossy().into(),
        renamed.to_string_lossy().into(),
    ])
    .await?;
    assert_eq!(cat.link_reviews(0).await?.total, 0);
    let media = cat.read_media(&id, true, None).await?;
    let dimensions = image::load_from_memory(&media.data)?;
    assert_eq!((dimensions.width(), dimensions.height()), (40, 50));
    Ok(())
}
#[tokio::test]
async fn choosing_new_item_keeps_rename_and_does_not_recreate_review() -> Result<()> {
    let (_temp, cat, original, renamed, id, review) = fixture().await?;
    let new_id = review.replacement.asset.id.clone();
    cat.resolve_link_review(review, LinkChoice::KeepRenamed)
        .await?;
    assert_eq!(
        cat.asset(&id).await?.path,
        renamed.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    assert_eq!(
        cat.asset(&new_id).await?.path,
        original.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&new_id).await?.tags, "");
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    assert_eq!(cat.link_reviews(0).await?.total, 0);
    Ok(())
}
#[tokio::test]
async fn stale_metadata_and_file_changes_are_rejected_without_partial_updates() -> Result<()> {
    let (_temp, cat, original, renamed, id, review) = fixture().await?;
    cat.update(
        id.clone(),
        "変更された名前".into(),
        "変更されたタグ".into(),
        "別のメモ".into(),
        2,
    )
    .await?;
    assert!(cat
        .resolve_link_review(review, LinkChoice::UseReplacement)
        .await
        .is_err());
    let fresh = cat.link_reviews(0).await?.items.remove(0);
    let mut bytes = std::fs::read(&original)?;
    bytes.push(0);
    std::fs::write(&original, &bytes)?;
    assert!(cat
        .resolve_link_review(fresh, LinkChoice::UseReplacement)
        .await
        .is_err());
    assert_eq!(
        cat.asset(&id).await?.path,
        renamed.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&id).await?.tags, "変更されたタグ");
    assert_eq!(cat.search(SearchRequest::default()).await?.total, 2);
    assert_eq!(cat.link_reviews(0).await?.total, 1);
    assert_eq!(std::fs::read(original)?, bytes);
    Ok(())
}
#[tokio::test]
async fn same_path_overwrite_and_case_only_external_rename_keep_id_without_review() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let original = temp.path().join("Picture.png");
    image::RgbImage::new(12, 13).save(&original)?;
    let cat = Catalog::open(&temp.path().join("data")).await?;
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    let old = cat.search(SearchRequest::default()).await?.items.remove(0);
    cat.update(old.id.clone(), old.name, "保持".into(), "メモ".into(), 4)
        .await?;
    let incoming = temp.path().join("temp.png");
    image::RgbImage::new(22, 23).save(&incoming)?;
    std::fs::remove_file(&original)?;
    std::fs::rename(incoming, &original)?;
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    assert_eq!(cat.asset(&old.id).await?.tags, "保持");
    assert_eq!(
        (
            cat.asset(&old.id).await?.width,
            cat.asset(&old.id).await?.height
        ),
        (22, 23)
    );
    let lower = temp.path().join("picture.png");
    std::fs::rename(original, &lower)?;
    cat.register(vec![lower.to_string_lossy().into()]).await?;
    assert_eq!(cat.search(SearchRequest::default()).await?.total, 1);
    assert_eq!(
        cat.asset(&old.id).await?.path,
        lower.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.link_reviews(0).await?.total, 0);
    Ok(())
}

#[tokio::test]
async fn deleted_previous_file_can_be_replaced_without_losing_the_item() -> Result<()> {
    let (_temp, cat, original, renamed, id, _review) = fixture().await?;
    std::fs::remove_file(renamed)?;
    cat.rescan().await?;
    let review = cat.link_reviews(0).await?.items.remove(0);
    assert!(review.previous.asset.missing);
    let adopted = cat
        .resolve_link_review(review, LinkChoice::UseReplacement)
        .await?;
    assert_eq!(adopted.id, id);
    assert_eq!(adopted.tags, "保持タグ");
    assert_eq!(adopted.path, original.canonicalize()?.to_string_lossy());
    assert_eq!(cat.search(SearchRequest::default()).await?.total, 1);
    Ok(())
}
#[tokio::test]
async fn old_operation_plans_cannot_touch_reassociated_files() -> Result<()> {
    use catalog::operations::{OperationRequest, OperationState};
    let (_temp, cat, original, renamed, id, review) = fixture().await?;
    let plan = cat
        .plan_operation(OperationRequest::Trash {
            asset_ids: vec![review.replacement.asset.id.clone()],
        })
        .await?;
    let old_plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "変更予定.png".into(),
        })
        .await?;
    let bytes_a = std::fs::read(&original)?;
    let bytes_b = std::fs::read(&renamed)?;
    cat.resolve_link_review(review, LinkChoice::UseReplacement)
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert_eq!(
        cat.execute_operation(&old_plan.id).await?.state,
        OperationState::NeedsReview
    );
    assert_eq!(std::fs::read(original)?, bytes_a);
    assert_eq!(std::fs::read(renamed)?, bytes_b);
    Ok(())
}
#[tokio::test]
async fn another_unresolved_generation_survives_an_id_merge() -> Result<()> {
    let (temp, cat, original, renamed, first_id, first_review) = fixture().await?;
    let second_id = first_review.replacement.asset.id;
    cat.update(
        second_id.clone(),
        "二番目".into(),
        "二番目のタグ".into(),
        "二番目のメモ".into(),
        1,
    )
    .await?;
    let second_path = original.with_file_name("二番目の改名.png");
    std::fs::rename(&original, &second_path)?;
    cat.register(vec![second_path.to_string_lossy().into()])
        .await?;
    image::RgbImage::new(60, 70).save(&original)?;
    cat.register(vec![original.to_string_lossy().into()])
        .await?;
    let reviews = cat.link_reviews(0).await?;
    assert_eq!(reviews.total, 3);
    let selected = reviews
        .items
        .into_iter()
        .find(|r| r.previous.asset.id == first_id && r.replacement.asset.id == second_id)
        .unwrap();
    cat.resolve_link_review(selected, LinkChoice::UseReplacement)
        .await?;
    drop(cat);
    let cat = Catalog::open(&temp.path().join("data")).await?;
    let reviews = cat.link_reviews(0).await?;
    assert_eq!(reviews.total, 1);
    let next = reviews.items.into_iter().next().unwrap();
    assert_eq!(next.previous.asset.id, first_id);
    assert_eq!(
        next.previous.asset.path,
        second_path.canonicalize()?.to_string_lossy()
    );
    assert_eq!(
        next.replacement.asset.path,
        original.canonicalize()?.to_string_lossy()
    );
    assert!(
        next.previous.asset.tags.contains("保持タグ")
            && next.previous.asset.tags.contains("二番目のタグ")
    );
    cat.resolve_link_review(next, LinkChoice::KeepRenamed)
        .await?;
    assert_eq!(cat.link_review_count().await?, 0);
    assert!(renamed.exists() && second_path.exists() && original.exists());
    assert_eq!(cat.search(SearchRequest::default()).await?.total, 3);
    Ok(())
}
#[tokio::test]
async fn review_details_are_paginated() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let folder = temp.path().join("images");
    std::fs::create_dir(&folder)?;
    for i in 0..35 {
        image::RgbImage::new(10, 11).save(folder.join(format!("{i:03}.png")))?;
    }
    let cat = Catalog::open(&temp.path().join("data")).await?;
    cat.register(vec![folder.to_string_lossy().into()]).await?;
    for i in 0..35 {
        std::fs::rename(
            folder.join(format!("{i:03}.png")),
            folder.join(format!("{i:03}-old.png")),
        )?;
    }
    cat.register(vec![folder.to_string_lossy().into()]).await?;
    for i in 0..35 {
        image::RgbImage::new(15, 16).save(folder.join(format!("{i:03}.png")))?;
    }
    cat.register(vec![folder.to_string_lossy().into()]).await?;
    assert_eq!(cat.link_review_count().await?, 35);
    let first = cat.link_reviews(0).await?;
    let next = cat.link_reviews(32).await?;
    assert_eq!(
        (first.total, first.items.len(), next.items.len()),
        (35, 32, 3)
    );
    let ids: std::collections::HashSet<_> = first
        .items
        .iter()
        .chain(&next.items)
        .map(|r| &r.id)
        .collect();
    assert_eq!(ids.len(), 35);
    Ok(())
}
