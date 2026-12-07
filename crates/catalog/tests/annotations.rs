use anyhow::Result;
use catalog::{
    annotations::*,
    linking::LinkChoice,
    operations::{OperationRequest, OperationState},
    search::{Filter, SearchRequest},
    Catalog,
};
use std::path::PathBuf;

async fn fixture() -> Result<(tempfile::TempDir, Catalog, PathBuf, String)> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("元画像📷.png");
    image::RgbaImage::new(30, 40).save(&source)?;
    let cat = Catalog::open(&temp.path().join("data")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items.remove(0).id;
    Ok((temp, cat, source, id))
}
async fn layer(cat: &Catalog, id: &str) -> Result<AnnotationLayer> {
    let page = cat.annotation_layers(id, 0).await?;
    Ok(AnnotationLayer {
        id: uuid::Uuid::new_v4().to_string(),
        asset_id: id.into(),
        name: "画像の注釈".into(),
        revision: 0,
        source_token: page.current_token.clone(),
        current_token: page.current_token,
        width: 30,
        height: 40,
        stale: false,
        shapes: vec![AnnotationShape {
            id: uuid::Uuid::new_v4().to_string(),
            color: "#ffbb44".into(),
            thickness: 3,
            geometry: AnnotationGeometry::Rectangle {
                x: 0.1,
                y: 0.2,
                width: 0.5,
                height: 0.4,
            },
        }],
    })
}

#[tokio::test]
async fn annotation_search_indexes_legacy_layers_and_tracks_latest_save() -> Result<()> {
    let (temp, cat, _, id) = fixture().await?;
    let mut draft = layer(&cat, &id).await?;
    draft.shapes[0].geometry = AnnotationGeometry::Label {
        x: 0.1,
        y: 0.2,
        text: "色を修正 ＡＢＣ「引用」".into(),
    };
    let saved = cat.save_annotation_layer(draft, false).await?;
    // Recreate the v20 schema and keep the persisted shapes for the upgrade.
    sqlx::raw_sql(
        "DROP TRIGGER annotations_search_insert;
         DROP TRIGGER annotations_search_update;
         DROP TRIGGER annotations_search_delete;
         DROP TABLE annotation_search;
         ALTER TABLE annotations DROP COLUMN search;
         PRAGMA user_version=20;",
    )
    .execute(&cat.db)
    .await?;
    cat.db.close().await;
    let cat = Catalog::open(&temp.path().join("data")).await?;
    for term in ["色を修正", "AbC", "修正"] {
        let filter = Filter::Text { value: term.into() };
        let page = cat
            .search(SearchRequest {
                filter: filter.clone(),
                ..Default::default()
            })
            .await?;
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].id, id);
        assert!(page.items[0].annotation_match);
        assert_eq!(cat.matching_ids(&filter).await?, [id.clone()]);
    }
    // The application combines the text with the active view and filters.
    let search = |value: &str| {
        cat.search(SearchRequest {
            filter: Filter::All {
                rules: vec![Filter::Text {
                    value: value.into(),
                }],
            },
            ..Default::default()
        })
    };
    assert!(!search("元画像").await?.items[0].annotation_match);
    let combined = cat
        .search(SearchRequest {
            filter: Filter::All {
                rules: vec![Filter::All {
                    rules: vec![
                        Filter::Text {
                            value: "元画像".into(),
                        },
                        Filter::Text {
                            value: "ＡＢＣ".into(),
                        },
                    ],
                }],
            },
            ..Default::default()
        })
        .await?;
    assert_eq!(combined.total, 1);
    assert!(combined.items[0].annotation_match);
    let mut edited = saved.clone();
    if let AnnotationGeometry::Label { text, .. } = &mut edited.shapes[0].geometry {
        *text = "書き直した色".into();
    }
    let edited = cat.save_annotation_layer(edited, false).await?;
    assert_eq!(search("色を修正").await?.total, 0);
    let page = search("書き直し").await?;
    assert_eq!(page.total, 1);
    assert!(page.items[0].annotation_match);
    cat.delete_annotation_layer(&id, &edited.id, edited.revision)
        .await?;
    assert_eq!(search("書き直し").await?.total, 0);
    Ok(())
}

#[tokio::test]
async fn revisions_reopen_image_updates_and_delete_preserve_original_bytes() -> Result<()> {
    let (temp, cat, source, id) = fixture().await?;
    let bytes = std::fs::read(&source)?;
    let draft = layer(&cat, &id).await?;
    let saved = cat.save_annotation_layer(draft.clone(), false).await?;
    assert_eq!(saved.revision, 1);
    assert!(cat.save_annotation_layer(draft, false).await.is_err());
    assert_eq!(std::fs::read(&source)?, bytes);
    cat.db.close().await;
    let cat = Catalog::open(&temp.path().join("data")).await?;
    let restored = cat.annotation_layer(&id, &saved.id).await?;
    assert!(!restored.stale);
    assert_eq!(
        serde_json::to_value(&restored.shapes)?,
        serde_json::to_value(&saved.shapes)?
    );
    image::RgbaImage::new(50, 60).save(&source)?;
    cat.rescan().await?;
    let changed_bytes = std::fs::read(&source)?;
    let stale = cat.annotation_layer(&id, &saved.id).await?;
    assert!(stale.stale);
    assert!(
        cat.save_annotation_layer(restored, true).await.is_err(),
        "an old live snapshot cannot acknowledge a newer change"
    );
    assert!(cat
        .save_annotation_layer(stale.clone(), false)
        .await
        .is_err());
    let accepted = cat.save_annotation_layer(stale, true).await?;
    assert!(!accepted.stale);
    assert_eq!(accepted.revision, 2);
    assert_eq!(std::fs::read(&source)?, changed_bytes);
    assert!(cat
        .delete_annotation_layer(&id, &saved.id, 1)
        .await
        .is_err());
    cat.delete_annotation_layer(&id, &saved.id, 2).await?;
    assert_eq!(cat.annotation_layers(&id, 0).await?.total, 0);
    assert_eq!(std::fs::read(&source)?, changed_bytes);
    Ok(())
}

#[tokio::test]
async fn malformed_geometry_and_duplicate_ids_never_create_partial_layers() -> Result<()> {
    let (_temp, cat, _source, id) = fixture().await?;
    let valid = layer(&cat, &id).await?;
    let mut bad = valid.clone();
    bad.shapes.push(bad.shapes[0].clone());
    assert!(cat.save_annotation_layer(bad, false).await.is_err());
    let mut bad = valid.clone();
    bad.shapes[0].geometry = AnnotationGeometry::Rectangle {
        x: 0.9,
        y: 0.2,
        width: 0.5,
        height: 0.4,
    };
    assert!(cat.save_annotation_layer(bad, false).await.is_err());
    let mut bad = valid.clone();
    bad.shapes[0].geometry = AnnotationGeometry::Stroke {
        points: vec![
            AnnotationPoint {
                x: f64::NAN,
                y: 0.2,
            },
            AnnotationPoint { x: 0.5, y: 0.5 },
        ],
    };
    assert!(cat.save_annotation_layer(bad, false).await.is_err());
    let mut bad = valid.clone();
    bad.shapes[0].color = "#<svg>!".into();
    assert!(cat.save_annotation_layer(bad, false).await.is_err());
    assert_eq!(cat.annotation_layers(&id, 0).await?.total, 0);
    let mut label = valid;
    label.shapes[0].geometry = AnnotationGeometry::Label {
        x: 0.1,
        y: 0.3,
        text: "<script>日本語😀</script>".into(),
    };
    let saved = cat.save_annotation_layer(label, false).await?;
    assert!(matches!(
        saved.shapes[0].geometry,
        AnnotationGeometry::Label { .. }
    ));
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn relink_keeps_both_annotation_sets_and_marks_the_old_source_for_review() -> Result<()> {
    let (temp, cat, source, id) = fixture().await?;
    let old = cat
        .save_annotation_layer(layer(&cat, &id).await?, false)
        .await?;
    let target = temp.path().join("別の参照.png");
    image::RgbaImage::new(40, 70).save(&target)?;
    cat.register(vec![target.to_string_lossy().into()]).await?;
    let target_id = cat
        .query("別の参照".into(), 0, None)
        .await?
        .items
        .remove(0)
        .id;
    let new = cat
        .save_annotation_layer(layer(&cat, &target_id).await?, false)
        .await?;
    std::fs::rename(&source, temp.path().join("外部移動.png"))?;
    let bytes = std::fs::read(&target)?;
    let operation = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: id.clone(),
            path: target.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&operation.id).await?.state,
        OperationState::Completed
    );
    assert_eq!(cat.annotation_layers(&id, 0).await?.total, 2);
    assert!(cat.annotation_layer(&id, &old.id).await?.stale);
    assert!(!cat.annotation_layer(&id, &new.id).await?.stale);
    assert!(cat.asset(&target_id).await.is_err());
    assert_eq!(std::fs::read(&target)?, bytes);
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn replacement_review_retains_annotations_on_their_surviving_images() -> Result<()> {
    let (temp, cat, source, id) = fixture().await?;
    let old = cat
        .save_annotation_layer(layer(&cat, &id).await?, false)
        .await?;
    let moved = temp.path().join("元の画像が残る.png");
    std::fs::rename(&source, &moved)?;
    image::RgbaImage::new(50, 80).save(&source)?;
    cat.rescan().await?;
    let replacement = cat
        .query("".into(), 0, None)
        .await?
        .items
        .into_iter()
        .find(|asset| asset.id != id)
        .unwrap();
    let new = cat
        .save_annotation_layer(layer(&cat, &replacement.id).await?, false)
        .await?;
    let review = cat.link_reviews(0).await?.items.remove(0);
    cat.resolve_link_review(review, LinkChoice::UseReplacement)
        .await?;
    let original = cat
        .query("".into(), 0, None)
        .await?
        .items
        .into_iter()
        .find(|asset| asset.path == moved.canonicalize().unwrap().to_string_lossy())
        .unwrap();
    assert_ne!(original.id, id);
    assert_eq!(cat.annotation_layers(&id, 0).await?.total, 1);
    assert_eq!(cat.annotation_layers(&original.id, 0).await?.total, 1);
    assert!(!cat.annotation_layer(&id, &new.id).await?.stale);
    assert!(!cat.annotation_layer(&original.id, &old.id).await?.stale);
    Ok(())
}
