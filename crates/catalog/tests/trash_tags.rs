use anyhow::Result;
use catalog::{
    collections::Collection,
    search::{Filter, SearchRequest, SetOp, Sort},
    selection::Selection,
    Catalog,
};

fn ids(ids: &[&str]) -> Selection {
    Selection::Ids {
        filter: None,
        ids: ids.iter().map(|s| s.to_string()).collect(),
    }
}
async fn names(cat: &Catalog, filter: Filter) -> Result<Vec<String>> {
    let mut names: Vec<String> = cat
        .search(SearchRequest {
            filter,
            ..Default::default()
        })
        .await?
        .items
        .into_iter()
        .map(|a| a.name)
        .collect();
    names.sort();
    Ok(names)
}
const ALL: Filter = Filter::All { rules: vec![] };
fn trash() -> Filter {
    Filter::All {
        rules: vec![Filter::Trash {}],
    }
}

#[tokio::test]
async fn trash_hides_restores_and_emptied_files_stay_out_after_rescan() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    for name in ["a", "b", "c"] {
        image::RgbImage::from_pixel(8, 8, image::Rgb([90, 120, 150]))
            .save(originals.join(format!("{name}.png")))?;
    }
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![originals.to_string_lossy().into()]).await?;
    let all = cat
        .search(SearchRequest::default())
        .await?
        .items;
    assert_eq!(all.len(), 3);
    let id = |name: &str| all.iter().find(|a| a.name == name).unwrap().id.clone();
    let (a, b) = (id("a.png"), id("b.png"));
    cat.update(a.clone(), "a.png".into(), "red".into(), "メモ".into(), 4)
        .await?;
    let folder = cat
        .save_collection(Collection {
            id: "".into(),
            name: "棚".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    cat.assign_collection(folder.id.clone(), vec![a.clone(), b.clone()], false)
        .await?;

    let mut moved = cat.trash_selection(ids(&[&a, &b])).await?;
    moved.sort();
    let mut expected = vec![a.clone(), b.clone()];
    expected.sort();
    assert_eq!(moved, expected);
    // Trashing again moves nothing, so an undo never restores unrelated files.
    assert!(cat.trash_selection(ids(&[&a])).await?.is_empty());
    // Trashed files leave every view, count, tag list and folder count.
    assert_eq!(names(&cat, ALL).await?, ["c.png"]);
    assert_eq!(cat.count(&ALL).await?, 1);
    assert!(cat.tags().await?.is_empty());
    let counts = cat.collection_counts().await?;
    assert_eq!(counts.iter().find(|c| c.id == folder.id).unwrap().count, 0);
    // A query selection (Ctrl+A) never reaches into the trash.
    let everything = Selection::Query {
        request: SearchRequest::default(),
        ranges: None,
        excluded: vec![],
        included: vec![],
    };
    assert_eq!(cat.resolve_selection(&everything).await?.len(), 1);
    // The trash view lists them, and restoring brings back their metadata.
    assert_eq!(names(&cat, trash()).await?, ["a.png", "b.png"]);
    assert_eq!(cat.restore_selection(ids(&[&a])).await?, 1);
    let restored = cat.asset(&a).await?;
    assert_eq!((restored.tags.as_str(), restored.rating), ("red", 4));
    assert_eq!(names(&cat, ALL).await?, ["a.png", "c.png"]);
    let counts = cat.collection_counts().await?;
    assert_eq!(counts.iter().find(|c| c.id == folder.id).unwrap().count, 1);

    // Emptying removes b from the trash; a rescan of its folder must not bring it back.
    assert_eq!(cat.empty_trash().await?, 1);
    assert!(names(&cat, trash()).await?.is_empty());
    cat.register(vec![originals.to_string_lossy().into()]).await?;
    assert_eq!(names(&cat, ALL).await?, ["a.png", "c.png"]);
    assert!(names(&cat, trash()).await?.is_empty());
    // Purging only touches trashed files, and the originals are never removed.
    assert_eq!(cat.purge_selection(ids(&[&a])).await?, 0);
    assert!(originals.join("b.png").exists());
    Ok(())
}

#[tokio::test]
async fn tag_rename_merges_and_updates_smart_folders_delete_removes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    for (id, tags) in [("1", "red,poster"), ("2", "red"), ("3", "poster,blue")] {
        sqlx::query("INSERT INTO assets(id,path,name,tags,search) VALUES(?,?,?,?,?)")
            .bind(id)
            .bind(format!("C:/f/{id}.png"))
            .bind(format!("{id}.png"))
            .bind(tags)
            .bind(tags)
            .execute(&cat.db)
            .await?;
    }
    let smart = cat
        .save_collection(Collection {
            id: "".into(),
            name: "赤".into(),
            parent_id: None,
            filter: Some(Filter::All {
                rules: vec![
                    Filter::Tag {
                        value: "red".into(),
                    },
                    Filter::Tags {
                        op: SetOp::Any,
                        values: vec!["red".into(), "crimson".into()],
                    },
                ],
            }),
        })
        .await?;
    assert_eq!(cat.rename_tag("red".into(), "crimson".into()).await?, 2);
    let tags = |cat: &Catalog, id: &'static str| {
        let cat = cat.clone();
        async move { Ok::<_, anyhow::Error>(cat.asset(id).await?.tags) }
    };
    assert_eq!(tags(&cat, "1").await?, "crimson,poster");
    // The smart folder follows the rename, without a duplicate value.
    let saved = cat
        .collections()
        .await?
        .into_iter()
        .find(|c| c.id == smart.id)
        .unwrap();
    assert_eq!(
        serde_json::to_value(saved.filter.unwrap())?,
        serde_json::json!({"kind":"all","rules":[
            {"kind":"tag","value":"crimson"},
            {"kind":"tags","op":"any","values":["crimson"]}
        ]})
    );
    // Renaming onto an existing tag merges, keeping each file's tags unique.
    assert_eq!(cat.rename_tag("crimson".into(), "poster".into()).await?, 2);
    assert_eq!(tags(&cat, "1").await?, "poster");
    assert_eq!(tags(&cat, "2").await?, "poster");
    // The search column follows, so keyword search finds the new name.
    assert_eq!(
        cat.count(&Filter::Text {
            value: "poster".into()
        })
        .await?,
        3
    );
    assert_eq!(cat.delete_tag("poster".into()).await?, 3);
    assert_eq!(tags(&cat, "3").await?, "blue");
    assert!(cat.rename_tag("a,b".into(), "c".into()).await.is_err());
    let listed: Vec<String> = cat.tags().await?.into_iter().map(|t| t.name).collect();
    assert_eq!(listed, ["blue"]);
    Ok(())
}

#[tokio::test]
async fn random_order_is_stable_per_seed_and_pages_cover_everything() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    let mut tx = cat.db.begin().await?;
    for i in 0..600 {
        sqlx::query("INSERT INTO assets(id,path,name,search) VALUES(?,?,?,?)")
            .bind(format!("id{i:04}"))
            .bind(format!("C:/f/{i}.png"))
            .bind(format!("{i:04}.png"))
            .bind("x")
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    async fn order(cat: &Catalog, seed: i64) -> Result<Vec<String>> {
        let mut ids = vec![];
        for offset in [0, 256, 512] {
            ids.extend(
                cat.search(SearchRequest {
                    sort: Sort::Random,
                    seed,
                    offset,
                    ..Default::default()
                })
                .await?
                .items
                .into_iter()
                .map(|a| a.id),
            );
        }
        Ok(ids)
    }
    let first = order(&cat, 7).await?;
    assert_eq!(first, order(&cat, 7).await?);
    let mut unique = first.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), 600);
    let other = order(&cat, 8).await?;
    assert_ne!(first, other);
    // Not simply the insertion order.
    assert_ne!(first, unique);
    Ok(())
}

#[tokio::test]
async fn tag_groups_follow_renames_merges_and_deletes() -> Result<()> {
    use catalog::tag_groups::TagGroup;
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    for (id, tags) in [("1", "red,blue"), ("2", "red")] {
        sqlx::query("INSERT INTO assets(id,path,name,tags,search) VALUES(?,?,?,?,?)")
            .bind(id)
            .bind(format!("C:/f/{id}.png"))
            .bind(format!("{id}.png"))
            .bind(tags)
            .bind(tags)
            .execute(&cat.db)
            .await?;
    }
    let colors = cat
        .save_tag_group(TagGroup {
            id: "".into(),
            name: "  色  ".into(),
            color: Some("#e5484d".into()),
            description: "説明".into(),
            tags: vec![],
        })
        .await?;
    assert_eq!((colors.name.as_str(), colors.description.as_str()), ("色", "説明"));
    // New groups go last; reordering puts them in the given order.
    let order = |groups: &[TagGroup]| groups.iter().map(|g| g.name.clone()).collect::<Vec<_>>();
    let other = cat
        .save_tag_group(TagGroup {
            id: "".into(),
            name: "その他".into(),
            color: None,
            description: String::new(),
            tags: vec![],
        })
        .await?;
    assert!(cat
        .save_tag_group(TagGroup {
            id: "".into(),
            name: "x".into(),
            color: Some("red".into()),
            description: String::new(),
            tags: vec![],
        })
        .await
        .is_err());
    assert_eq!(order(&cat.tag_groups().await?), ["色", "その他"]);
    cat.reorder_tag_groups(vec![other.id.clone(), colors.id.clone()]).await?;
    assert_eq!(order(&cat.tag_groups().await?), ["その他", "色"]);
    cat.assign_tag_group(colors.id.clone(), vec!["red".into(), "blue".into()], false)
        .await?;
    // Favourites follow renames and deletes like group membership does.
    cat.set_tag_favorite(vec!["red".into()], true).await?;
    assert_eq!(cat.tag_favorites().await?, ["red"]);
    cat.assign_tag_group(other.id.clone(), vec!["red".into()], false)
        .await?;
    let groups = cat.tag_groups().await?;
    let tags_of = |groups: &[TagGroup], id: &str| {
        groups.iter().find(|g| g.id == id).unwrap().tags.clone()
    };
    assert_eq!(tags_of(&groups, &colors.id), ["blue", "red"]);
    // Renaming keeps membership; merging onto a member does not duplicate it.
    cat.rename_tag("red".into(), "crimson".into()).await?;
    let groups = cat.tag_groups().await?;
    assert_eq!(tags_of(&groups, &colors.id), ["blue", "crimson"]);
    assert_eq!(tags_of(&groups, &other.id), ["crimson"]);
    assert_eq!(cat.tag_favorites().await?, ["crimson"]);
    cat.rename_tag("crimson".into(), "blue".into()).await?;
    let groups = cat.tag_groups().await?;
    assert_eq!(tags_of(&groups, &colors.id), ["blue"]);
    assert_eq!(tags_of(&groups, &other.id), ["blue"]);
    // Removing from one group leaves the other; deleting the tag clears both.
    cat.assign_tag_group(other.id.clone(), vec!["blue".into()], true)
        .await?;
    assert!(tags_of(&cat.tag_groups().await?, &other.id).is_empty());
    assert_eq!(cat.tag_favorites().await?, ["blue"]);
    cat.delete_tag("blue".into()).await?;
    assert!(tags_of(&cat.tag_groups().await?, &colors.id).is_empty());
    assert!(cat.tag_favorites().await?.is_empty());
    // Deleting a group never touches the files' tags.
    cat.assign_tag_group(colors.id.clone(), vec!["blue".into()], false)
        .await?;
    sqlx::query("UPDATE assets SET tags='blue' WHERE id='2'")
        .execute(&cat.db)
        .await?;
    cat.delete_tag_group(colors.id.clone()).await?;
    assert_eq!(cat.tag_groups().await?.len(), 1);
    assert_eq!(cat.asset("2").await?.tags, "blue");
    Ok(())
}

#[tokio::test]
async fn recently_used_lists_opened_files_newest_first() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    for id in ["a", "b", "c"] {
        sqlx::query("INSERT INTO assets(id,path,name,search) VALUES(?,?,?,?)")
            .bind(id)
            .bind(format!("C:/f/{id}.png"))
            .bind(format!("{id}.png"))
            .bind(id)
            .execute(&cat.db)
            .await?;
    }
    cat.mark_used("b").await?;
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    cat.mark_used("a").await?;
    cat.mark_used("missing").await?;
    let page = cat
        .search(SearchRequest {
            filter: Filter::All {
                rules: vec![Filter::Used {}],
            },
            sort: Sort::Used,
            descending: true,
            ..Default::default()
        })
        .await?;
    assert_eq!(
        page.items.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
        ["a", "b"]
    );
    Ok(())
}

#[tokio::test]
async fn random_orders_differ_across_seeds_even_for_a_few_files() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(dir.path()).await?;
    for i in 0..4 {
        sqlx::query("INSERT INTO assets(id,path,name,search) VALUES(?,?,?,?)")
            .bind(format!("id{i}"))
            .bind(format!("C:/f/{i}.png"))
            .bind(format!("{i}.png"))
            .bind("x")
            .execute(&cat.db)
            .await?;
    }
    let mut orders = std::collections::HashSet::new();
    for seed in 0..40 {
        let ids: Vec<String> = cat
            .search(SearchRequest {
                sort: Sort::Random,
                seed: seed * 7919,
                ..Default::default()
            })
            .await?
            .items
            .into_iter()
            .map(|a| a.id)
            .collect();
        orders.insert(ids.join(","));
    }
    // A rotation-only shuffle could produce at most 4 orders of 4 files.
    assert!(orders.len() > 8, "only {} distinct orders", orders.len());
    Ok(())
}
