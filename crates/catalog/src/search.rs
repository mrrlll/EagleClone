use crate::{normalized, Asset, Catalog, Page};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Row, Sqlite};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Filter {
    All { rules: Vec<Filter> },
    Any { rules: Vec<Filter> },
    Text { value: String },
    Tag { value: String },
    Format { value: String },
    Rating { min: i64, max: i64 },
    Width { min: i64, max: i64 },
    Height { min: i64, max: i64 },
    Size { min: f64, max: f64 },
    AspectRatio { min: f64, max: f64 },
    Date { after: f64, before: f64 },
    Source { path: String },
    Directory { path: String },
    Collection { id: String },
    Color { hex: String, tolerance: f64 },
    Missing { value: bool },
}
impl Default for Filter {
    fn default() -> Self {
        Self::All { rules: vec![] }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Sort {
    #[default]
    Name,
    Modified,
    Added,
    Size,
    Rating,
    Width,
    Height,
    AspectRatio,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS)]
pub struct SearchRequest {
    #[serde(default)]
    pub filter: Filter,
    #[serde(default)]
    pub offset: i64,
    #[serde(default)]
    pub sort: Sort,
    #[serde(default)]
    pub descending: bool,
}

pub(crate) fn predicate(q: &mut QueryBuilder<'_, Sqlite>, f: &Filter, depth: usize) -> Result<()> {
    predicate_with_color(q, f, depth, false)
}
fn predicate_with_color(
    q: &mut QueryBuilder<'_, Sqlite>,
    f: &Filter,
    depth: usize,
    color_exists: bool,
) -> Result<()> {
    ensure!(depth <= 12, "検索条件の階層が深すぎます");
    match f {
        Filter::All { rules } | Filter::Any { rules } => {
            ensure!(rules.len() <= 100, "検索条件が多すぎます");
            if rules.is_empty() {
                q.push(if matches!(f, Filter::All { .. }) {
                    "1"
                } else {
                    "0"
                });
            } else {
                q.push("(");
                for (i, rule) in rules.iter().enumerate() {
                    if i > 0 {
                        q.push(if matches!(f, Filter::All { .. }) {
                            " AND "
                        } else {
                            " OR "
                        });
                    }
                    predicate_with_color(q, rule, depth + 1, color_exists)?;
                }
                q.push(")");
            }
        }
        Filter::Text { value } => {
            let text = normalized(value);
            ensure!(text.len() <= 4096, "検索文字列が長すぎます");
            if text.is_empty() {
                q.push("1");
            } else if text.chars().count() >= 3 {
                q.push("a.rowid IN (SELECT rowid FROM asset_search WHERE asset_search MATCH ")
                    .push_bind(format!("\"{}\"", text.replace('"', "\"\"")))
                    .push(")");
            } else {
                q.push("instr(a.search,").push_bind(text).push(")>0");
            }
        }
        Filter::Tag { value } => {
            ensure!(!value.contains(','), "タグにカンマは使えません");
            q.push("instr(',' || a.tags || ',',")
                .push_bind(format!(",{},", value.trim()))
                .push(")>0");
        }
        Filter::Format { value } => {
            q.push("a.format=").push_bind(
                value
                    .to_lowercase()
                    .replace("jpeg", "jpg")
                    .replace("tiff", "tif"),
            );
        }
        Filter::Source { path } => {
            q.push("instr(a.path,")
                .push_bind(format!("{}\\", path.trim_end_matches('\\')))
                .push(")=1");
        }
        Filter::Directory { path } => {
            let prefix = format!("{}\\", path.trim_end_matches('\\'));
            q.push("(instr(a.path,").push_bind(prefix.clone())
                .push(")=1 AND instr(substr(a.path,")
                .push_bind(prefix.chars().count() as i64 + 1)
                .push("),'\\')=0)");
        }
        Filter::Collection { id } => {
            q.push("a.id IN (WITH RECURSIVE tree(id) AS (SELECT id FROM collections WHERE id=")
                .push_bind(id.clone()).push(" UNION ALL SELECT c.id FROM collections c JOIN tree ON c.parent_id=tree.id) SELECT asset_id FROM collection_assets WHERE collection_id IN (SELECT id FROM tree))");
        }
        Filter::Missing { value } => {
            q.push("a.missing=").push_bind(*value);
        }
        Filter::Rating { min, max } | Filter::Width { min, max } | Filter::Height { min, max } => {
            ensure!(*min >= 0 && min <= max, "数値範囲が正しくありません");
            q.push(match f {
                Filter::Rating { .. } => "a.rating",
                Filter::Width { .. } => "a.width",
                _ => "a.height",
            })
            .push(" BETWEEN ")
            .push_bind(*min)
            .push(" AND ")
            .push_bind(*max);
        }
        Filter::Size { min, max }
        | Filter::AspectRatio { min, max }
        | Filter::Date {
            after: min,
            before: max,
        } => {
            ensure!(
                min.is_finite() && max.is_finite() && *min >= 0.0 && min <= max,
                "数値範囲が正しくありません"
            );
            q.push(match f {
                Filter::Size { .. } => "a.size",
                Filter::Date { .. } => "a.modified_ms",
                _ => "(1.0*a.width/NULLIF(a.height,0))",
            })
            .push(" BETWEEN ")
            .push_bind(*min)
            .push(" AND ")
            .push_bind(*max);
        }
        Filter::Color { hex, tolerance } => {
            // Build candidates once, rather than doing an indexed color lookup
            // for every asset. The Lab cube is a superset of the exact sphere.
            q.push(if color_exists {
                "EXISTS(SELECT 1 FROM asset_colors c INDEXED BY asset_color_asset_lab WHERE c.asset_id=a.id AND "
            } else {
                "a.id IN (SELECT DISTINCT c.asset_id FROM asset_colors c INDEXED BY asset_color_asset_lab WHERE "
            });
            color_condition(q, hex, *tolerance)?;
            q.push(")");
        }
    }
    Ok(())
}
fn color_condition(q: &mut QueryBuilder<'_, Sqlite>, hex: &str, tolerance: f64) -> Result<()> {
    ensure!(
        tolerance.is_finite() && (0.0..=200.0).contains(&tolerance),
        "色の許容差が正しくありません"
    );
    let [l, a, b] = crate::colors::hex_lab(hex)?;
    q.push("c.l BETWEEN ")
        .push_bind(l - tolerance)
        .push(" AND ")
        .push_bind(l + tolerance)
        .push(" AND c.a BETWEEN ")
        .push_bind(a - tolerance)
        .push(" AND ")
        .push_bind(a + tolerance)
        .push(" AND c.b BETWEEN ")
        .push_bind(b - tolerance)
        .push(" AND ")
        .push_bind(b + tolerance)
        .push(" AND ((c.l-")
        .push_bind(l)
        .push(")*(c.l-")
        .push_bind(l)
        .push(")+(c.a-")
        .push_bind(a)
        .push(")*(c.a-")
        .push_bind(a)
        .push(")+(c.b-")
        .push_bind(b)
        .push(")*(c.b-")
        .push_bind(b)
        .push("))<=")
        .push_bind(tolerance * tolerance);
    Ok(())
}

fn identity_filter(filter: &Filter) -> bool {
    match filter {
        Filter::All { rules } => rules.iter().all(identity_filter),
        Filter::Text { value } => normalized(value).is_empty(),
        _ => false,
    }
}
fn single_rule(filter: &Filter) -> Option<&Filter> {
    if let Filter::All { rules } = filter {
        let mut effective = rules.iter().filter(|rule| !identity_filter(rule));
        let first = effective.next()?;
        if effective.next().is_some() {
            return None;
        }
        single_rule(first)
    } else {
        Some(filter)
    }
}
pub(crate) fn sort_value(sort: &Sort, alias: &str) -> String {
    match sort {
        Sort::Name => format!("{alias}.name COLLATE NOCASE"),
        Sort::Modified => format!("{alias}.modified_ms"),
        Sort::Added => format!("{alias}.indexed_ms"),
        Sort::Size => format!("{alias}.size"),
        Sort::Rating => format!("{alias}.rating"),
        Sort::Width => format!("{alias}.width"),
        Sort::Height => format!("{alias}.height"),
        Sort::AspectRatio => format!("(1.0*{alias}.width/NULLIF({alias}.height,0))"),
    }
}
pub(crate) fn order(q: &mut QueryBuilder<'_, Sqlite>, request: &SearchRequest) {
    q.push(" ORDER BY ")
        .push(sort_value(&request.sort, "a"))
        .push(if request.descending { " DESC" } else { " ASC" })
        .push(",a.id");
}

fn numeric_only(filter: &Filter, depth: usize) -> bool {
    if depth > 12 {
        return false;
    }
    match filter {
        Filter::All { rules } | Filter::Any { rules } => {
            rules.iter().all(|rule| numeric_only(rule, depth + 1))
        }
        Filter::Rating { .. }
        | Filter::Width { .. }
        | Filter::Height { .. }
        | Filter::Size { .. }
        | Filter::AspectRatio { .. }
        | Filter::Date { .. } => true,
        Filter::Text { value } => normalized(value).is_empty(),
        _ => false,
    }
}
fn sort_index(sort: &Sort) -> &'static str {
    match sort {
        Sort::Name => "asset_name_nocase",
        Sort::Modified => "asset_modified",
        Sort::Added => "asset_indexed",
        Sort::Size => "asset_size",
        Sort::Rating => "asset_rating",
        Sort::Width => "asset_width",
        Sort::Height => "asset_height",
        Sort::AspectRatio => "asset_aspect",
    }
}

impl Catalog {
    pub async fn search(&self, request: SearchRequest) -> Result<Page> {
        let mut tx = self.db.begin().await?;
        let mut count = QueryBuilder::new("SELECT count(*) FROM assets a");
        if numeric_only(&request.filter, 0) {
            count.push(" INDEXED BY asset_numeric");
        }
        count.push(" WHERE ");
        predicate(&mut count, &request.filter, 0)?;
        // A standalone indexed search can count its candidates directly. In
        // particular, color counts must not perform 100k random asset lookups.
        match single_rule(&request.filter) {
            Some(Filter::Color { hex, tolerance }) => {
                count = QueryBuilder::new("SELECT count(DISTINCT c.asset_id) FROM asset_colors c INDEXED BY asset_color_asset_lab WHERE ");
                color_condition(&mut count, hex, *tolerance)?;
            }
            Some(Filter::Text { value }) if normalized(value).chars().count() >= 3 => {
                count = QueryBuilder::new(
                    "SELECT count(*) FROM asset_search WHERE asset_search MATCH ",
                );
                count.push_bind(format!("\"{}\"", normalized(value).replace('"', "\"\"")));
            }
            _ => {}
        }
        let total = count
            .build_query_scalar::<i64>()
            .fetch_one(&mut *tx)
            .await?;
        let mut color_exists = false;
        if total > 0 && matches!(single_rule(&request.filter), Some(Filter::Color { .. })) {
            let all: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
                .fetch_one(&mut *tx)
                .await?;
            // A dense, early color page needs only a small number of covering
            // lookups, stopping at the first matching color per image. Sparse
            // or deep pages retain the materialized distinct candidate plan.
            let expected_checks = (request.offset.max(0) as i128 + 256) * all as i128;
            color_exists = expected_checks <= total as i128 * 2048;
        }
        // Select the page's row IDs first, so sorts never carry notes, paths and
        // the large normalized full-text column for every matching asset.
        let mut query = QueryBuilder::new("SELECT a.id,a.path,a.name,a.tags,a.note,a.rating,a.width,a.height,a.size,a.missing,a.thumbnail,a.duration_ms,a.indexed_ms FROM assets a JOIN (SELECT a.rowid AS selected_rowid FROM assets a");
        // For broad matches, walk the sort index until the requested page is
        // filled instead of fetching and sorting thousands of full records.
        // Sparse matches keep SQLite's selective filter-index plan.
        if total >= 4096 {
            query.push(" INDEXED BY ").push(sort_index(&request.sort));
        }
        query.push(" WHERE ");
        predicate_with_color(&mut query, &request.filter, 0, color_exists)?;
        order(&mut query, &request);
        query
            .push(" LIMIT 256 OFFSET ")
            .push_bind(request.offset.max(0));
        query.push(") selected ON a.rowid=selected.selected_rowid");
        order(&mut query, &request);
        let items = query
            .build()
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .map(asset_from_row)
            .collect();
        tx.commit().await?;
        Ok(Page { items, total })
    }
    pub async fn matching_ids(&self, filter: &Filter) -> Result<Vec<String>> {
        let mut query = QueryBuilder::new("SELECT a.id FROM assets a WHERE ");
        predicate(&mut query, filter, 0)?;
        Ok(query.build_query_scalar().fetch_all(&self.db).await?)
    }
}
pub(crate) fn asset_from_row(r: &sqlx::sqlite::SqliteRow) -> Asset {
    let path: String = r.get("path");
    let kind = if crate::audio::supported(std::path::Path::new(&path)){crate::MediaKind::Audio} else if crate::fonts::supported(std::path::Path::new(&path)){crate::MediaKind::Font} else if crate::video::supported(std::path::Path::new(&path)) {
        crate::MediaKind::Video
    } else {
        crate::MediaKind::Image
    };
    Asset {
        id: r.get("id"),
        path,
        name: r.get("name"),
        tags: r.get("tags"),
        note: r.get("note"),
        rating: r.get("rating"),
        width: r.get("width"),
        height: r.get("height"),
        size: r.get("size"),
        missing: r.get("missing"),
        thumbnail: r.get("thumbnail"),
        kind,
        duration_ms: r.get("duration_ms"),
        indexed_ms:r.try_get("indexed_ms").unwrap_or(0.),
    }
}
