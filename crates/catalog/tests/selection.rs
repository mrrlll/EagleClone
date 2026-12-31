use anyhow::Result;
use catalog::{
    collections::Collection,
    search::{Filter, SearchRequest, Sort},
    selection::{MetadataPatch, Selection, SelectionRange, TagChange},
    Catalog,
};

async fn seed(count: usize) -> Result<(tempfile::TempDir, Catalog)> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    let mut tx = cat.db.begin().await?;
    for i in 0..count {
        sqlx::query("INSERT INTO assets(id,path,name,tags,note,rating,search,format) VALUES(?,?,?,?,?,0,?,'png')")
        .bind(format!("asset-{i}")).bind(dir.path().join(format!("{i:05}.png")).to_string_lossy().as_ref()).bind(format!("素材{i:05}")).bind("保持タグ").bind(format!("個別メモ{i}")).bind(format!("素材{i:05} 保持タグ 個別メモ{i}")).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok((dir, cat))
}
fn all() -> Selection {
    Selection::Query {
        request: SearchRequest::default(),
        ranges: None,
        excluded: vec![],
        included: vec![],
    }
}
#[tokio::test]
async fn frozen_ranges_match_filtered_pages_for_every_sort_and_direction() -> Result<()> {
    let (_dir, cat) = seed(45).await?;
    sqlx::query("UPDATE assets SET rating=rowid%6,width=rowid%5,height=CASE WHEN rowid%7=0 THEN 0 ELSE rowid%4 END,size=rowid%3,modified_ms=rowid%9,indexed_ms=rowid%8,name=CASE WHEN rowid%2=0 THEN 'Ab' ELSE 'aB' END")
        .execute(&cat.db).await?;
    for sort in [
        Sort::Name,
        Sort::Modified,
        Sort::Added,
        Sort::Size,
        Sort::Rating,
        Sort::Width,
        Sort::Height,
        Sort::AspectRatio,
    ] {
        for descending in [false, true] {
            let request = SearchRequest {
                filter: Filter::Rating { min: 2, max: 4 },
                sort: sort.clone(),
                descending,
                offset: 256,
                seed: 0,
            };
            let page = cat
                .search(SearchRequest {
                    offset: 0,
                    ..request.clone()
                })
                .await?;
            let expected: Vec<_> = page.items.iter().map(|a| a.id.clone()).collect();
            for (start, end) in [(2, 7), (7, 2), (4, 4)] {
                let selected = cat
                    .freeze_range(
                        request.clone(),
                        expected[start].clone(),
                        expected[end].clone(),
                        None,
                    )
                    .await?;
                assert_eq!(
                    cat.resolve_selection(&selected).await?,
                    expected[start.min(end)..=start.max(end)],
                    "{sort:?}, descending={descending}"
                );
            }
            let union = cat
                .freeze_range(
                    request.clone(),
                    expected[2].clone(),
                    expected[4].clone(),
                    Some(Selection::Ids {
                        filter: None,
                        ids: vec![expected[0].clone(), expected[3].clone()],
                    }),
                )
                .await?;
            assert_eq!(
                cat.resolve_selection(&union).await?,
                vec![
                    expected[0].clone(),
                    expected[3].clone(),
                    expected[2].clone(),
                    expected[4].clone()
                ]
            );
            for (anchor, target, message) in [
                ("missing", expected[0].as_str(), "開始画像"),
                (expected[0].as_str(), "missing", "終了画像"),
                // asset-0 has rating 1, outside the chosen filter.
                ("asset-0", expected[0].as_str(), "開始画像"),
            ] {
                let error = cat
                    .freeze_range(request.clone(), anchor.into(), target.into(), None)
                    .await
                    .unwrap_err();
                assert!(error.to_string().contains(message), "{error:#}");
            }
        }
    }
    let error = cat
        .freeze_range(
            SearchRequest {
                filter: Filter::Any { rules: vec![] },
                ..Default::default()
            },
            "asset-0".into(),
            "asset-1".into(),
            None,
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("開始画像"));
    Ok(())
}
#[tokio::test]
async fn frozen_range_crosses_pages_and_survives_sort_changes() -> Result<()> {
    let (_dir, cat) = seed(600).await?;
    let selection = cat
        .freeze_range(
            SearchRequest::default(),
            "asset-250".into(),
            "asset-270".into(),
            None,
        )
        .await?;
    assert_eq!(cat.selection_summary(&selection).await?.count, 21);
    sqlx::query("UPDATE assets SET name='先頭' WHERE id='asset-260'")
        .execute(&cat.db)
        .await?;
    let ids = cat.resolve_selection(&selection).await?;
    assert!(ids.contains(&"asset-260".into()));
    assert!(!ids.contains(&"asset-271".into()));
    let mut previous = all();
    if let Selection::Query { excluded, .. } = &mut previous {
        *excluded = vec!["asset-251".into(), "asset-50".into()];
    }
    let union = cat
        .freeze_range(
            SearchRequest::default(),
            "asset-250".into(),
            "asset-270".into(),
            Some(previous),
        )
        .await?;
    assert!(matches!(&union, Selection::Query { ranges: None, .. }));
    assert_eq!(cat.selection_summary(&union).await?.count, 599);
    Ok(())
}

#[tokio::test]
async fn frozen_range_uses_one_snapshot_while_another_connection_reorders_images() -> Result<()> {
    let (_dir, cat) = seed(2_000).await?;
    let writer = cat.db.clone();
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(2));
    let writer_barrier = barrier.clone();
    let writes = tokio::spawn(async move {
        writer_barrier.wait().await;
        for iteration in 0..25 {
            sqlx::query(if iteration % 2 == 0 {
                "UPDATE assets SET name=printf('%05d',2000-rowid)"
            } else {
                "UPDATE assets SET name=printf('%05d',rowid-1)"
            })
            .execute(&writer)
            .await?;
        }
        Ok::<_, sqlx::Error>(())
    });
    barrier.wait().await;
    for _ in 0..25 {
        let selection = cat
            .freeze_range(
                SearchRequest::default(),
                "asset-10".into(),
                "asset-270".into(),
                None,
            )
            .await?;
        let Selection::Ids { ids, .. } = selection else {
            panic!("Expected frozen IDs")
        };
        let numbers: Vec<usize> = ids
            .iter()
            .map(|id| id.strip_prefix("asset-").unwrap().parse().unwrap())
            .collect();
        let ascending: Vec<usize> = (10..=270).collect();
        let descending: Vec<usize> = (10..=270).rev().collect();
        assert!(
            numbers == ascending || numbers == descending,
            "A range mixed two ordering snapshots"
        );
    }
    writes.await??;
    Ok(())
}
#[tokio::test]
async fn all_results_exclusions_bulk_metadata_and_collection() -> Result<()> {
    let (dir, cat) = seed(5000).await?;
    let original = dir.path().join("00000.png");
    image::RgbImage::new(20, 30).save(&original)?;
    let before = std::fs::read(&original)?;
    let mut selection = all();
    if let Selection::Query { excluded, .. } = &mut selection {
        *excluded = vec!["asset-1".into(), "asset-4".into()];
    }
    assert_eq!(cat.selection_summary(&selection).await?.count, 4998);
    let result = cat
        .update_selection(
            selection.clone(),
            MetadataPatch {
                tags: Some(TagChange::Add {
                    values: vec!["追加タグ".into()],
                }),
                rating: Some(4),
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(result, 4998);
    assert_eq!(cat.asset("asset-0").await?.tags, "保持タグ,追加タグ");
    assert_eq!(cat.asset("asset-0").await?.note, "個別メモ0");
    assert_eq!(cat.asset("asset-1").await?.tags, "保持タグ");
    assert_eq!(cat.asset("asset-4").await?.rating, 0);
    assert_eq!(
        cat.search(SearchRequest {
            filter: Filter::Text {
                value: "追加タグ".into()
            },
            ..Default::default()
        })
        .await?
        .total,
        4998
    );
    let collection = cat
        .save_collection(Collection {
            id: "".into(),
            name: "分類".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    assert_eq!(
        cat.assign_selection(collection.id.clone(), selection.clone(), false)
            .await?,
        4998
    );
    assert_eq!(
        cat.search(SearchRequest {
            filter: Filter::Collection {
                id: collection.id.clone()
            },
            ..Default::default()
        })
        .await?
        .total,
        4998
    );
    cat.assign_selection(collection.id.clone(), selection, true)
        .await?;
    assert_eq!(
        cat.search(SearchRequest {
            filter: Filter::Collection { id: collection.id },
            ..Default::default()
        })
        .await?
        .total,
        0
    );
    assert_eq!(std::fs::read(original)?, before);
    Ok(())
}
#[tokio::test]
async fn range_union_include_exclude_and_descending_order() -> Result<()> {
    let (_dir, cat) = seed(30).await?;
    let selection = Selection::Query {
        request: SearchRequest::default(),
        ranges: Some(vec![
            SelectionRange { start: 0, end: 2 },
            SelectionRange { start: 1, end: 3 },
        ]),
        excluded: vec!["asset-1".into()],
        included: vec!["asset-25".into(), "asset-2".into()],
    };
    let ids = cat.resolve_selection(&selection).await?;
    assert_eq!(ids, vec!["asset-0", "asset-2", "asset-3", "asset-25"]);
    let selection = Selection::Query {
        request: SearchRequest {
            sort: Sort::Name,
            descending: true,
            ..Default::default()
        },
        ranges: Some(vec![SelectionRange { start: 0, end: 1 }]),
        excluded: vec![],
        included: vec![],
    };
    assert_eq!(
        cat.resolve_selection(&selection).await?,
        vec!["asset-29", "asset-28"]
    );
    cat.update_selection(
        selection,
        MetadataPatch {
            tags: Some(TagChange::Replace { values: vec![] }),
            note: Some("".into()),
            ..Default::default()
        },
    )
    .await?;
    assert_eq!(cat.asset("asset-29").await?.note, "");
    assert_eq!(cat.asset("asset-29").await?.tags, "");
    assert_eq!(cat.asset("asset-27").await?.note, "個別メモ27");
    Ok(())
}
#[tokio::test]
async fn invalid_selection_or_patch_never_partially_changes_metadata() -> Result<()> {
    let (_dir, cat) = seed(5).await?;
    let selection = Selection::Ids {
        filter: None,
        ids: vec!["asset-0".into(), "missing".into()],
    };
    assert!(cat
        .update_selection(
            selection,
            MetadataPatch {
                note: Some("overwrite".into()),
                ..Default::default()
            }
        )
        .await
        .is_err());
    assert_eq!(cat.asset("asset-0").await?.note, "個別メモ0");
    assert!(cat
        .update_selection(
            all(),
            MetadataPatch {
                rating: Some(9),
                ..Default::default()
            }
        )
        .await
        .is_err());
    assert!(cat
        .update_selection(all(), MetadataPatch::default())
        .await
        .is_err());
    let ids = Selection::Ids {
        filter: None,
        ids: vec!["asset-0".into(), "asset-0".into()],
    };
    assert_eq!(cat.selection_summary(&ids).await?.count, 1);
    assert_eq!(
        cat.update_selection(
            ids,
            MetadataPatch {
                tags: Some(TagChange::Remove {
                    values: vec!["保持タグ".into()]
                }),
                ..Default::default()
            }
        )
        .await?,
        1
    );
    assert_eq!(cat.asset("asset-0").await?.tags, "");
    Ok(())
}

#[tokio::test]
async fn rating_undo_restores_mixed_ratings_without_overwriting_newer_changes() -> Result<()> {
    let (_dir, cat) = seed(3).await?;
    sqlx::query("UPDATE assets SET rating=3 WHERE id='asset-1'")
        .execute(&cat.db).await?;
    let previous = cat.rate_selection(all(), 5).await?;
    assert_eq!(previous[0].len(), 2);
    assert_eq!(previous[3], ["asset-1"]);
    let _ = cat.rate_selection(Selection::Ids { filter: None, ids: vec!["asset-2".into()] }, 2).await?;
    assert_eq!(cat.undo_rating(5, previous).await?, 2);
    assert_eq!(cat.asset("asset-0").await?.rating, 0);
    assert_eq!(cat.asset("asset-1").await?.rating, 3);
    assert_eq!(cat.asset("asset-2").await?.rating, 2);
    Ok(())
}
#[tokio::test]
async fn viewer_ids_keep_files_the_viewer_window_shows() -> Result<()> {
    let (dir, cat) = seed(6).await?;
    for (i, name) in ["a.pdf", "b.TXT", "c.xlsx", "d.ttf", "e.png", "f.pdf"]
        .iter()
        .enumerate()
    {
        sqlx::query("UPDATE assets SET path=? WHERE id=?")
            .bind(dir.path().join(name).to_string_lossy().as_ref())
            .bind(format!("asset-{i}"))
            .execute(&cat.db)
            .await?;
    }
    sqlx::query("UPDATE assets SET missing=1 WHERE id='asset-5'")
        .execute(&cat.db)
        .await?;
    let ids = cat
        .selection_viewer_ids(&Selection::Ids {
            filter: None,
            ids: ["asset-4", "asset-3", "asset-0", "asset-1", "asset-2", "asset-5"]
                .map(String::from)
                .to_vec(),
        })
        .await?;
    assert_eq!(ids, ["asset-3", "asset-0", "asset-1", "asset-2"]);
    let mut all_ids = cat.selection_viewer_ids(&all()).await?;
    all_ids.sort();
    assert_eq!(all_ids, ["asset-0", "asset-1", "asset-2", "asset-3"]);
    Ok(())
}
