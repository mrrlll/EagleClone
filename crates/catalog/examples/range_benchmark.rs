//! Compare range-query transfer costs using only an owned, generated fixture.
use anyhow::{ensure, Result};
use catalog::{search::SearchRequest, selection::Selection, Catalog};
use serde_json::json;
use std::{path::PathBuf, time::Instant};

fn stats(mut values: Vec<f64>) -> serde_json::Value {
    values.sort_by(f64::total_cmp);
    json!({"p50_ms":values[values.len()/2], "p95_ms":values[(values.len()*95).div_ceil(100)-1], "samples_ms":values})
}

#[tokio::main]
async fn main() -> Result<()> {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("range_benchmark <generated fixture root>"),
    );
    ensure!(
        root.join(".eagleclone-generated-fixture").is_file(),
        "Generated fixture marker required"
    );
    let cat = Catalog::open(&root.join("library")).await?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
        .fetch_one(&cat.db)
        .await?;
    ensure!(count == 100_000, "Expected 100,000 generated records");
    let sql = "SELECT a.id FROM assets a WHERE 1 ORDER BY a.name COLLATE NOCASE ASC,a.id";
    let all: Vec<String> = sqlx::query_scalar(sql).fetch_all(&cat.db).await?;
    let mut cases = vec![];
    for (start, end) in [(50_000, 50_001), (250, 270), (40_000, 49_999)] {
        let mut legacy = vec![];
        let mut bounded = vec![];
        for iteration in 0..22 {
            // Alternate first/second position to reduce the effect of cache order.
            for old in if iteration % 2 == 0 {
                [true, false]
            } else {
                [false, true]
            } {
                let begin = Instant::now();
                let result = if old {
                    let ids: Vec<String> = sqlx::query_scalar(sql).fetch_all(&cat.db).await?;
                    let first = ids.iter().position(|id| id == &all[start]).unwrap();
                    let last = ids.iter().position(|id| id == &all[end]).unwrap();
                    ids[first..=last].to_vec()
                } else {
                    match cat
                        .freeze_range(
                            SearchRequest::default(),
                            all[start].clone(),
                            all[end].clone(),
                            None,
                        )
                        .await?
                    {
                        Selection::Ids { ids, .. } => ids,
                        _ => unreachable!(),
                    }
                };
                let elapsed = begin.elapsed().as_secs_f64() * 1000.;
                ensure!(
                    result == all[start..=end],
                    "Range differs from the original algorithm"
                );
                if iteration >= 2 {
                    if old {
                        legacy.push(elapsed)
                    } else {
                        bounded.push(elapsed)
                    }
                }
            }
        }
        cases.push(json!({"range":[start,end],"selected":end-start+1,"legacy_transferred_ids":count,"bounded_transferred_ids":end-start+3,"legacy":stats(legacy),"bounded":stats(bounded)}));
    }
    println!(
        "{}",
        serde_json::to_string_pretty(
            &json!({"fixture":root,"count":count,"method":"Real catalog DB and SQLx; alternating legacy fetch-all and bounded freeze_range; 2 warmups then 20 samples; no GUI or background jobs", "cases":cases})
        )?
    );
    Ok(())
}
