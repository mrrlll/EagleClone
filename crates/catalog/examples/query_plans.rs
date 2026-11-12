use anyhow::Result;
use catalog::Catalog;
use sqlx::Row;
use std::{path::PathBuf, time::Instant};
#[tokio::main]
async fn main() -> Result<()> {
    let cat = Catalog::open(&PathBuf::from(
        std::env::args().nth(1).expect("data directory"),
    ))
    .await?;
    let cases = [
        ("numeric_count", "SELECT count(*) FROM assets a WHERE rating BETWEEN 4 AND 5 AND width BETWEEN 1000 AND 2500"),
        ("numeric_page", "SELECT a.rowid FROM assets a WHERE rating BETWEEN 4 AND 5 AND width BETWEEN 1000 AND 2500 ORDER BY modified_ms,a.id LIMIT 256"),
        ("numeric_ordered", "SELECT a.rowid FROM assets a INDEXED BY asset_modified WHERE rating BETWEEN 4 AND 5 AND width BETWEEN 1000 AND 2500 ORDER BY modified_ms,a.id LIMIT 256"),
        ("fts_count", "SELECT count(*) FROM assets a WHERE a.rowid IN (SELECT rowid FROM asset_search WHERE asset_search MATCH '\"写真素材\"')"),
        ("fts_page", "SELECT a.rowid FROM assets a WHERE a.rowid IN (SELECT rowid FROM asset_search WHERE asset_search MATCH '\"写真素材\"') ORDER BY name COLLATE NOCASE,a.id LIMIT 256"),
        ("fts_ordered", "SELECT a.rowid FROM assets a INDEXED BY asset_name_nocase WHERE a.rowid IN (SELECT rowid FROM asset_search WHERE asset_search MATCH '\"写真素材\"') ORDER BY name COLLATE NOCASE,a.id LIMIT 256"),
        ("color_count", "SELECT count(*) FROM assets a WHERE a.id IN (SELECT asset_id FROM asset_colors WHERE l BETWEEN 0 AND 100)"),
        ("color_page", "SELECT a.rowid FROM assets a WHERE a.id IN (SELECT asset_id FROM asset_colors WHERE l BETWEEN 0 AND 100) ORDER BY name COLLATE NOCASE,a.id LIMIT 256"),
        ("color_ordered", "SELECT a.rowid FROM assets a INDEXED BY asset_name_nocase WHERE a.id IN (SELECT asset_id FROM asset_colors WHERE l BETWEEN 0 AND 100) ORDER BY name COLLATE NOCASE,a.id LIMIT 256"),
    ];
    for (name, sql) in cases {
        let plans = sqlx::query(&format!("EXPLAIN QUERY PLAN {sql}"))
            .fetch_all(&cat.db)
            .await?;
        let start = Instant::now();
        let rows = sqlx::query(sql).fetch_all(&cat.db).await?;
        println!(
            "{name}: {:.1}ms, {} rows",
            start.elapsed().as_secs_f64() * 1000.,
            rows.len()
        );
        for row in plans {
            println!("  {}", row.get::<String, _>("detail"));
        }
    }
    let [l, a, b] = catalog::colors::hex_lab("#a08060")?;
    let condition = format!("c.l BETWEEN {} AND {} AND c.a BETWEEN {} AND {} AND c.b BETWEEN {} AND {} AND ((c.l-{l})*(c.l-{l})+(c.a-{a})*(c.a-{a})+(c.b-{b})*(c.b-{b}))<=1600", l-40.,l+40.,a-40.,a+40.,b-40.,b+40.);
    for (name, sql) in [
        ("covering_exists_count", format!("SELECT count(*) FROM assets a WHERE EXISTS(SELECT 1 FROM asset_colors c INDEXED BY asset_color_asset_lab WHERE c.asset_id=a.id AND {condition})")),
        ("covering_exists_page", format!("SELECT a.rowid FROM assets a INDEXED BY asset_name_nocase WHERE EXISTS(SELECT 1 FROM asset_colors c INDEXED BY asset_color_asset_lab WHERE c.asset_id=a.id AND {condition}) ORDER BY name COLLATE NOCASE,a.id LIMIT 256")),
    ] {
        let plans = sqlx::query(&format!("EXPLAIN QUERY PLAN {sql}")).fetch_all(&cat.db).await?;
        let mut samples = vec![];
        for _ in 0..20 { let start = Instant::now(); sqlx::query(&sql).fetch_all(&cat.db).await?; samples.push(start.elapsed().as_secs_f64()*1000.); }
        samples.sort_by(f64::total_cmp);
        println!("{name}: p95 {:.1}ms", samples[18]);
        for row in plans { println!("  {}", row.get::<String,_>("detail")); }
    }
    for sql in [format!("SELECT count(*) FROM assets a WHERE a.id IN (SELECT c.asset_id FROM asset_colors c WHERE {condition})"), format!("SELECT a.rowid FROM assets a INDEXED BY asset_name_nocase WHERE a.id IN (SELECT c.asset_id FROM asset_colors c WHERE {condition}) ORDER BY name COLLATE NOCASE,a.id LIMIT 256")] {
        let plans = sqlx::query(&format!("EXPLAIN QUERY PLAN {sql}")).fetch_all(&cat.db).await?;
        let start = Instant::now();
        let rows = sqlx::query(&sql).fetch_all(&cat.db).await?;
        println!("exact color: {:.1}ms, {} rows", start.elapsed().as_secs_f64()*1000., rows.len());
        for row in plans { println!("  {}", row.get::<String,_>("detail")); }
    }
    for (name, sql) in [
        ("full_color_join", format!("SELECT a.id,a.path,a.name,a.tags,a.note,a.rating,a.width,a.height,a.size,a.missing,a.thumbnail FROM assets a JOIN (SELECT a.rowid AS selected_rowid FROM assets a INDEXED BY asset_name_nocase WHERE a.id IN (SELECT c.asset_id FROM asset_colors c WHERE {condition}) ORDER BY a.name COLLATE NOCASE,a.id LIMIT 256 OFFSET 0) selected ON a.rowid=selected.selected_rowid ORDER BY a.name COLLATE NOCASE,a.id")),
        ("full_color_cross", format!("SELECT a.id,a.path,a.name,a.tags,a.note,a.rating,a.width,a.height,a.size,a.missing,a.thumbnail FROM (SELECT a.rowid AS selected_rowid FROM assets a INDEXED BY asset_name_nocase WHERE a.id IN (SELECT c.asset_id FROM asset_colors c WHERE {condition}) ORDER BY a.name COLLATE NOCASE,a.id LIMIT 256 OFFSET 0) selected CROSS JOIN assets a WHERE a.rowid=selected.selected_rowid ORDER BY a.name COLLATE NOCASE,a.id")),
    ] {
        let plans = sqlx::query(&format!("EXPLAIN QUERY PLAN {sql}")).fetch_all(&cat.db).await?;
        let start = Instant::now();
        let rows = sqlx::query(&sql).fetch_all(&cat.db).await?;
        println!("{name}: {:.1}ms, {} rows", start.elapsed().as_secs_f64()*1000., rows.len());
        for row in plans { println!("  {}", row.get::<String,_>("detail")); }
    }
    let color = "SELECT c.asset_id FROM asset_colors c WHERE c.l BETWEEN ? AND ? AND c.a BETWEEN ? AND ? AND c.b BETWEEN ? AND ? AND ((c.l-?)*(c.l-?)+(c.a-?)*(c.a-?)+(c.b-?)*(c.b-?))<=?";
    for (name, sql) in [
        ("bound_color_count", format!("SELECT count(*) FROM assets a WHERE a.id IN ({color})")),
        ("bound_color_page", format!("SELECT a.id,a.path,a.name,a.tags,a.note,a.rating,a.width,a.height,a.size,a.missing,a.thumbnail FROM assets a JOIN (SELECT a.rowid AS selected_rowid FROM assets a INDEXED BY asset_name_nocase WHERE a.id IN ({color}) ORDER BY a.name COLLATE NOCASE,a.id LIMIT 256 OFFSET 0) selected ON a.rowid=selected.selected_rowid ORDER BY a.name COLLATE NOCASE,a.id")),
    ] {
        let explain = format!("EXPLAIN QUERY PLAN {sql}");
        let mut plan = sqlx::query(&explain);
        for value in [l-40.,l+40.,a-40.,a+40.,b-40.,b+40.,l,l,a,a,b,b,1600.] { plan = plan.bind(value); }
        let plans = plan.fetch_all(&cat.db).await?;
        println!("{name}");
        for row in plans { println!("  {}", row.get::<String,_>("detail")); }
        for i in 0..5 {
            let mut query = sqlx::query(&sql);
            for value in [l-40.,l+40.,a-40.,a+40.,b-40.,b+40.,l,l,a,a,b,b,1600.] { query = query.bind(value); }
            let start = Instant::now();
            let rows = query.fetch_all(&cat.db).await?;
            println!("  iteration {i}: {:.1}ms, {} rows", start.elapsed().as_secs_f64()*1000., rows.len());
        }
    }
    Ok(())
}
