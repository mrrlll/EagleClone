//! Metadata-query benchmark. Synthetic records deliberately do not measure file scanning or UI.
use anyhow::{ensure, Result};
use catalog::{
    search::{Filter, SearchRequest, Sort},
    selection::Selection,
    Catalog,
};
use serde_json::json;
use std::{path::PathBuf, time::Instant};

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    let directory = PathBuf::from(
        args.get(1)
            .expect("benchmark <data directory> [rows] [report path]"),
    );
    let rows: i64 = args
        .get(2)
        .map(|s| s.parse())
        .transpose()?
        .unwrap_or(100_000);
    let colors_per_asset: i64 = args.get(5).map(|s| s.parse()).transpose()?.unwrap_or(1);
    ensure!(
        (1..=5).contains(&colors_per_asset),
        "colors per asset must be between 1 and 5"
    );
    let cat = Catalog::open(&directory).await?;
    let current: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
        .fetch_one(&cat.db)
        .await?;
    ensure!(
        rows > 0 && rows <= 1_000_000,
        "rows must be between 1 and 1000000"
    );
    ensure!(
        current == 0 || current == rows,
        "existing catalog count differs from the benchmark size"
    );
    if current == 0 {
        let start = Instant::now();
        let mut tx = cat.db.begin().await?;
        sqlx::query("WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i+1<?) INSERT INTO assets(id,path,name,tags,note,rating,width,height,size,search,format,modified_ms,indexed_ms) SELECT printf('bench%06d',i),printf('C:\\写真資料\\2026\\秋の撮影\\素材%06d.jpg',i),printf('写真素材%06d.jpg',i),CASE i%3 WHEN 0 THEN '風景,秋' WHEN 1 THEN '人物,資料' ELSE '写真,背景' END,CASE i%7 WHEN 0 THEN '夕焼けの海辺で撮影した参照資料。人物の配置と自然光を記録。' ELSE '撮影時のメモ。写真と背景の参考に保存した素材。' END,i%6,640+(i%8)*320,480+(i%5)*180,100000+(i%300)*10000,printf('写真素材%06d.jpg c:\\写真資料\\2026\\秋の撮影\\素材%06d.jpg ',i,i)||CASE i%3 WHEN 0 THEN '風景 秋 ' WHEN 1 THEN '人物 資料 ' ELSE '写真 背景 ' END||CASE i%7 WHEN 0 THEN '夕焼けの海辺で撮影した参照資料。人物の配置と自然光を記録。' ELSE '撮影時のメモ。写真と背景の参考に保存した素材。' END,'jpg',1700000000000+i,1700000000000+i FROM n")
            .bind(rows).execute(&mut *tx).await?;
        sqlx::query("WITH RECURSIVE colors(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM colors WHERE i+1<?) INSERT INTO asset_colors SELECT id,50+i*2,10+i,20+i FROM assets CROSS JOIN colors")
            .bind(colors_per_asset)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        sqlx::query("INSERT INTO asset_search(asset_search) VALUES('optimize')")
            .execute(&cat.db)
            .await?;
        eprintln!(
            "Seeded {rows} metadata records in {:.2}s",
            start.elapsed().as_secs_f64()
        );
    }
    let color_rows: i64 = sqlx::query_scalar("SELECT count(*) FROM asset_colors")
        .fetch_one(&cat.db)
        .await?;
    ensure!(
        color_rows == rows * colors_per_asset,
        "existing color count differs from requested fixture"
    );
    let shape = |filter, sort, offset| SearchRequest {
        filter,
        sort,
        offset,
        descending: false,
        seed: 0,
    };
    let text = |value: &str| Filter::Text {
        value: value.into(),
    };
    let cases = vec![
        (
            "ui_initial",
            shape(
                Filter::All {
                    rules: vec![text(""), Filter::default()],
                },
                Sort::Name,
                0,
            ),
        ),
        (
            "page_middle",
            shape(Filter::default(), Sort::Name, rows / 2),
        ),
        (
            "page_last",
            shape(Filter::default(), Sort::Name, rows - 256),
        ),
        (
            "page_middle_known_total",
            shape(Filter::default(), Sort::Name, rows / 2),
        ),
        (
            "page_last_known_total",
            shape(Filter::default(), Sort::Name, rows - 256),
        ),
        ("trigram_common", shape(text("写真素材"), Sort::Name, 0)),
        ("trigram_note", shape(text("夕焼け"), Sort::Name, 0)),
        ("trigram_rare", shape(text("097531"), Sort::Name, 0)),
        ("one_character", shape(text("海"), Sort::Name, 0)),
        ("two_characters", shape(text("人物"), Sort::Name, 0)),
        (
            "tag",
            shape(
                Filter::Tag {
                    value: "風景".into(),
                },
                Sort::Name,
                0,
            ),
        ),
        (
            "numeric",
            shape(
                Filter::All {
                    rules: vec![
                        Filter::Rating { min: 4, max: 5 },
                        Filter::Width {
                            min: 1000,
                            max: 2500,
                        },
                    ],
                },
                Sort::Modified,
                0,
            ),
        ),
        (
            "color",
            shape(
                Filter::Color {
                    hex: "#a08060".into(),
                    tolerance: 40.,
                },
                Sort::Name,
                0,
            ),
        ),
    ];
    let mut metrics = vec![];
    for (name, request) in cases {
        if args
            .get(4)
            .is_some_and(|selected| !selected.split(',').any(|case| case == name))
        {
            continue;
        }
        let known_total = if name.ends_with("_known_total") {
            Some(cat.search(SearchRequest { offset: 0, ..request.clone() }).await?.total)
        } else {
            None
        };
        let cold = Instant::now();
        let result = cat.search_with_total(request.clone(), known_total).await?;
        let cold_ms = cold.elapsed().as_secs_f64() * 1000.;
        let mut samples = vec![];
        for _ in 0..20 {
            let start = Instant::now();
            let page = cat.search_with_total(request.clone(), known_total).await?;
            assert_eq!(page.total, result.total);
            samples.push(start.elapsed().as_secs_f64() * 1000.);
        }
        samples.sort_by(f64::total_cmp);
        metrics.push(json!({"case":name,"matches":result.total,"returned":result.items.len(),"first_ms":cold_ms,"p50_ms":samples[10],"p95_ms":samples[18],"max_ms":samples[19]}));
        eprintln!("{name}: p95 {:.1}ms", samples[18]);
    }
    let start = Instant::now();
    let summary = cat
        .selection_summary(&Selection::Query {
            request: SearchRequest::default(),
            ranges: None,
            excluded: vec![],
            included: vec![],
        })
        .await?;
    let selection_ms = start.elapsed().as_secs_f64() * 1000.;
    let start = Instant::now();
    let tags = cat.tags().await?;
    let tags_ms = start.elapsed().as_secs_f64() * 1000.;
    let report = serde_json::to_string_pretty(
        &json!({"scope":"synthetic metadata only; no file scan, decoding, IPC or rendering", "rows":rows,"colors_per_asset":colors_per_asset,"debug":cfg!(debug_assertions),"metrics":metrics,"selection":{"count":summary.count,"ms":selection_ms},"tags":{"count":tags.len(),"ms":tags_ms}}),
    )?;
    if let Some(path) = args.get(3) {
        tokio::fs::write(path, &report).await?;
    }
    println!("{report}");
    Ok(())
}
