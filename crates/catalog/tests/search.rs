use anyhow::Result;
use catalog::{
    collections::Collection,
    search::{Filter, SearchRequest},
    Catalog,
};

#[tokio::test]
async fn broad_and_sparse_pages_keep_stable_sort_and_filter_semantics() -> Result<()> {
    use catalog::search::Sort;
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    let mut tx = cat.db.begin().await?;
    let mut expected = vec![];
    for i in 0..5000 {
        let id = format!("id{i:05}");
        let name = format!("{}{:03}", if i % 2 == 0 { "Ab" } else { "aB" }, i % 100);
        let rating = i % 6;
        let width = 100 + i % 11;
        let height = if i % 13 == 0 { 0 } else { 80 + i % 9 };
        sqlx::query(
            "INSERT INTO assets(id,path,name,search,rating,width,height) VALUES(?,?,?,?,?,?,?)",
        )
        .bind(&id)
        .bind(format!("C:\\fixture\\{id}.png"))
        .bind(&name)
        .bind(format!("{} 共通素材", name.to_lowercase()))
        .bind(rating)
        .bind(width)
        .bind(height)
        .execute(&mut *tx)
        .await?;
        expected.push((id, name.to_ascii_lowercase(), rating, width, height));
    }
    tx.commit().await?;
    for sort in [Sort::Name, Sort::Rating, Sort::Width, Sort::AspectRatio] {
        for descending in [false, true] {
            let mut sorted = expected.clone();
            sorted.sort_by(|a, b| {
                let order = match sort {
                    Sort::Name => a.1.cmp(&b.1),
                    Sort::Rating => a.2.cmp(&b.2),
                    Sort::Width => a.3.cmp(&b.3),
                    _ => {
                        let aspect = |row: &(String, String, i32, i32, i32)| {
                            (row.4 != 0).then(|| row.3 as f64 / row.4 as f64)
                        };
                        aspect(a).partial_cmp(&aspect(b)).unwrap()
                    }
                };
                (if descending { order.reverse() } else { order }).then(a.0.cmp(&b.0))
            });
            for offset in [0, 256, 4864] {
                let page = cat
                    .search(SearchRequest {
                        filter: Filter::Text {
                            value: "共通素材".into(),
                        },
                        sort: sort.clone(),
                        descending,
                        offset,
                    })
                    .await?;
                assert_eq!(page.total, 5000);
                assert_eq!(
                    page.items.iter().map(|a| &a.id).collect::<Vec<_>>(),
                    sorted
                        .iter()
                        .skip(offset as usize)
                        .take(256)
                        .map(|a| &a.0)
                        .collect::<Vec<_>>()
                );
            }
        }
    }
    let sparse = cat
        .search(SearchRequest {
            filter: Filter::All {
                rules: vec![
                    Filter::Text {
                        value: "ab001".into(),
                    },
                    Filter::Rating { min: 1, max: 1 },
                ],
            },
            ..Default::default()
        })
        .await?;
    let expected_sparse = expected
        .iter()
        .filter(|a| a.1 == "ab001" && a.2 == 1)
        .count();
    assert_eq!(sparse.total, expected_sparse as i64);
    assert!(sparse.items.iter().all(|a| a.rating == 1));
    sqlx::query("INSERT INTO asset_colors VALUES('id00000',50,10,20),('id00000',50,10,20)")
        .execute(&cat.db)
        .await?;
    let color = cat
        .search(SearchRequest {
            filter: Filter::Color {
                hex: "#a08060".into(),
                tolerance: 100.,
            },
            ..Default::default()
        })
        .await?;
    assert_eq!(color.total, 1);
    assert_eq!(color.items[0].id, "id00000");
    sqlx::query("INSERT INTO asset_colors SELECT id,50,10,20 FROM assets UNION ALL SELECT id,52,12,22 FROM assets").execute(&cat.db).await?;
    let color_filter = Filter::Color {
        hex: "#a08060".into(),
        tolerance: 100.,
    };
    let broad = cat
        .search(SearchRequest {
            filter: Filter::All {
                rules: vec![
                    Filter::Text { value: "".into() },
                    Filter::All {
                        rules: vec![color_filter.clone()],
                    },
                ],
            },
            ..Default::default()
        })
        .await?;
    assert_eq!(broad.total, 5000);
    assert_eq!(broad.items.len(), 256);
    assert_eq!(
        broad
            .items
            .iter()
            .map(|a| &a.id)
            .collect::<std::collections::HashSet<_>>()
            .len(),
        256
    );
    let compound = cat
        .search(SearchRequest {
            filter: Filter::All {
                rules: vec![
                    color_filter,
                    Filter::Text {
                        value: "ab001".into(),
                    },
                ],
            },
            ..Default::default()
        })
        .await?;
    assert_eq!(compound.total, 50);
    let deep = cat
        .search(SearchRequest {
            filter: Filter::Color {
                hex: "#a08060".into(),
                tolerance: 100.,
            },
            offset: 4864,
            ..Default::default()
        })
        .await?;
    let mut names = expected.clone();
    names.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)));
    assert_eq!(
        deep.items.iter().map(|a| &a.id).collect::<Vec<_>>(),
        names.iter().skip(4864).map(|a| &a.0).collect::<Vec<_>>()
    );
    Ok(())
}

#[tokio::test]
async fn text_filters_collections_colors_duplicates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let images = dir.path().join("images");
    std::fs::create_dir(&images)?;
    let first = images.join("青空画像と猫.png");
    image::RgbImage::from_pixel(20, 30, image::Rgb([0, 0, 255])).save(&first)?;
    std::fs::copy(&first, images.join("複製.png"))?;
    image::RgbImage::from_pixel(40, 10, image::Rgb([255, 0, 0]))
        .save(images.join("赤い画像.png"))?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![images.to_string_lossy().into()]).await?;
    let query = |filter| SearchRequest {
        filter,
        ..Default::default()
    };
    assert_eq!(
        cat.search(query(Filter::Text {
            value: "青空画像".into()
        }))
        .await?
        .total,
        1
    );
    assert_eq!(
        cat.search(query(Filter::Text {
            value: "猫".into()
        }))
        .await?
        .total,
        1
    );
    assert_eq!(
        cat.search(query(Filter::Text { value: "%".into() }))
            .await?
            .total,
        0
    );
    assert_eq!(
        cat.search(query(Filter::Text {
            value: "\" OR *".into()
        }))
        .await?
        .total,
        0
    );
    assert_eq!(
        cat.search(query(Filter::Width { min: 20, max: 20 }))
            .await?
            .total,
        2
    );
    assert_eq!(
        cat.search(query(Filter::Format {
            value: "PNG".into()
        }))
        .await?
        .total,
        3
    );
    assert_eq!(
        cat.search(query(Filter::Source {
            path: images.canonicalize()?.to_string_lossy().into()
        }))
        .await?
        .total,
        3
    );
    assert_eq!(
        cat.search(query(Filter::Color {
            hex: "#0000ff".into(),
            tolerance: 20.0
        }))
        .await?
        .total,
        2
    );
    assert!(cat
        .search(query(Filter::Color {
            hex: "invalid".into(),
            tolerance: 20.0
        }))
        .await
        .is_err());
    let blue = cat
        .search(query(Filter::Text {
            value: "青空画像".into(),
        }))
        .await?
        .items
        .remove(0);
    cat.update(
        blue.id.clone(),
        blue.name,
        "空, 青, 青".into(),
        "春のメモ".into(),
        4,
    )
    .await?;
    assert_eq!(
        cat.search(query(Filter::All {
            rules: vec![
                Filter::Tag {
                    value: "空".into()
                },
                Filter::Rating { min: 4, max: 5 }
            ]
        }))
        .await?
        .total,
        1
    );
    assert_eq!(
        cat.search(query(Filter::Any {
            rules: vec![
                Filter::Text {
                    value: "春のメモ".into()
                },
                Filter::Width { min: 40, max: 40 }
            ]
        }))
        .await?
        .total,
        2
    );
    let root = cat
        .save_collection(Collection {
            id: "".into(),
            name: "素材".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    let child = cat
        .save_collection(Collection {
            id: "".into(),
            name: "空".into(),
            parent_id: Some(root.id.clone()),
            filter: None,
        })
        .await?;
    cat.assign_collection(child.id.clone(), vec![blue.id], false)
        .await?;
    assert_eq!(
        cat.search(query(Filter::Collection {
            id: root.id.clone()
        }))
        .await?
        .total,
        1
    );
    let mut cycle = root;
    cycle.parent_id = Some(child.id);
    assert!(cat.save_collection(cycle).await.is_err());
    let smart = cat
        .save_collection(Collection {
            id: "".into(),
            name: "高評価".into(),
            parent_id: None,
            filter: Some(Filter::Rating { min: 4, max: 5 }),
        })
        .await?;
    assert_eq!(cat.search(query(smart.filter.unwrap())).await?.total, 1);
    let groups = cat.duplicates().await?;
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].items.len(), 2);
    assert!(first.exists());
    Ok(())
}

#[tokio::test]
async fn directory_filter_returns_only_immediate_files() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    for (id,path) in [("direct",r"C:\資料\a.png"),("nested",r"C:\資料\子\b.png"),("sibling",r"C:\資料別\c.png")] {
        sqlx::query("INSERT INTO assets(id,path,name,search) VALUES(?,?,?,?)")
            .bind(id).bind(path).bind(id).bind(id).execute(&cat.db).await?;
    }
    let result = cat.search(SearchRequest {filter:Filter::Directory{path:r"C:\資料".into()},..Default::default()}).await?;
    assert_eq!(result.total,1);
    assert_eq!(result.items[0].id,"direct");
    Ok(())
}
