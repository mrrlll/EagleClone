use anyhow::Result;
use catalog::Catalog;
#[tokio::test]
async fn folders_are_scoped_and_tag_counts_are_per_asset() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("日本語📁");
    std::fs::create_dir_all(root.join("子フォルダ"))?;
    std::fs::create_dir_all(root.join("空フォルダ"))?;
    image::RgbImage::new(10, 20).save(root.join("画像.png"))?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let children = cat.folders(root.to_string_lossy().into()).await?;
    assert_eq!(children.len(), 2);
    assert!(children.iter().any(|f| f.name == "空フォルダ"));
    assert!(cat
        .folders(dir.path().to_string_lossy().into())
        .await
        .is_err());
    assert!(cat
        .folders(dir.path().join("data").to_string_lossy().into())
        .await
        .is_err());
    sqlx::query("UPDATE assets SET tags='風景,人物,風景' ")
        .execute(&cat.db)
        .await?;
    let tags = cat.tags().await?;
    assert_eq!(tags.len(), 2);
    assert!(tags.iter().all(|t| t.count == 1));
    Ok(())
}
