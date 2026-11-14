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
    // Previews come from the files inside (subfolders too), first few by path;
    // a folder whose name merely starts the same way is not included.
    let photos = root.join("写真");
    std::fs::create_dir_all(photos.join("奥"))?;
    std::fs::create_dir_all(root.join("写真2"))?;
    for name in ["a.png", "b.png", "c.png", "d.png"] {
        image::RgbImage::new(8, 8).save(photos.join(name))?;
    }
    image::RgbImage::new(8, 8).save(photos.join("奥").join("e.png"))?;
    image::RgbImage::new(8, 8).save(root.join("写真2").join("似た名前.png"))?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let children = cat.folders(root.to_string_lossy().into()).await?;
    let find = |name: &str| children.iter().find(|f| f.name == name).unwrap();
    let previews = &find("写真").previews;
    assert_eq!(previews.len(), 3, "{previews:?}");
    assert!(previews.iter().all(|p| std::path::Path::new(p).exists()));
    assert!(find("写真").has_children);
    // Counts are direct: 写真 holds a–d itself and one subfolder (奥).
    assert_eq!((find("写真").files, find("写真").subfolders), (4, 1));
    assert_eq!((find("写真2").files, find("写真2").subfolders), (1, 0));
    assert!(!find("写真2").has_children);
    assert_eq!(find("写真2").previews.len(), 1);
    assert!(find("空フォルダ").previews.is_empty());
    assert!(!find("空フォルダ").has_children);
    let inner = cat.folders(photos.to_string_lossy().into()).await?;
    assert_eq!(inner[0].previews.len(), 1, "files deeper down count too");
    sqlx::query("UPDATE assets SET tags='風景,人物,風景' WHERE name='画像.png'")
        .execute(&cat.db)
        .await?;
    let tags = cat.tags().await?;
    assert_eq!(tags.len(), 2);
    assert!(tags.iter().all(|t| t.count == 1));
    // Related tags: found together first, then the most used, never the given ones.
    for (name, tags) in [
        ("a.png", "TRPG,NPC"),
        ("b.png", "TRPG,NPC,片耳"),
        ("c.png", "背景"),
        ("d.png", "背景"),
        ("e.png", "背景,通常"),
    ] {
        sqlx::query("UPDATE assets SET tags=? WHERE name=?")
            .bind(tags)
            .bind(name)
            .execute(&cat.db)
            .await?;
    }
    let related = cat.related_tags(vec!["TRPG".into()], 12).await?;
    assert_eq!(&related[..3], ["NPC", "片耳", "背景"], "{related:?}");
    assert!(!related.contains(&"TRPG".to_string()));
    assert_eq!(cat.related_tags(vec![], 1).await?, ["背景"]);
    Ok(())
}
