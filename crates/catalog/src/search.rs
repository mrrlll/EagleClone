use crate::{normalized, Asset, Catalog, Page};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Row, Sqlite};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Filter {
    All {
        rules: Vec<Filter>,
    },
    Any {
        rules: Vec<Filter>,
    },
    Text {
        value: String,
    },
    Tag {
        value: String,
    },
    Format {
        value: String,
    },
    Rating {
        min: i64,
        max: i64,
    },
    Width {
        min: i64,
        max: i64,
    },
    Height {
        min: i64,
        max: i64,
    },
    Size {
        min: f64,
        max: f64,
    },
    AspectRatio {
        min: f64,
        max: f64,
    },
    Date {
        after: f64,
        before: f64,
    },
    Source {
        path: String,
    },
    Directory {
        path: String,
    },
    Collection {
        id: String,
    },
    Color {
        hex: String,
        tolerance: f64,
    },
    Missing {
        value: bool,
    },
    /// Inverts one rule, so any condition can be used as an exclusion.
    Not {
        rule: Box<Filter>,
    },
    Name {
        op: TextOp,
        value: String,
    },
    Note {
        op: TextOp,
        value: String,
    },
    /// Matches against the comma-separated tag list of each file.
    Tags {
        op: SetOp,
        values: Vec<String>,
    },
    /// Membership in ordinary folders (collections), including their subfolders.
    Folders {
        op: SetOp,
        ids: Vec<String>,
    },
    Formats {
        op: SetOp,
        values: Vec<String>,
    },
    Kinds {
        values: Vec<crate::MediaKind>,
    },
    Shape {
        value: Shape,
    },
    /// When the file was added to the library, in Unix milliseconds.
    Added {
        after: f64,
        before: f64,
    },
    /// A window ending now, re-evaluated on every search.
    Recent {
        field: DateField,
        days: f64,
    },
    /// Playback length in milliseconds.
    Duration {
        min: f64,
        max: f64,
    },
    /// Files in the in-app trash. Without this rule, trashed files are hidden.
    Trash {},
    /// Files that have been opened (previewed or opened in another app).
    Used {},
    /// 「インポート」: files added without a folder that have not been sorted yet.
    Inbox {},
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TextOp {
    Contains,
    NotContains,
    Equals,
    StartsWith,
    EndsWith,
    Empty,
    NotEmpty,
}
/// `Empty` and `NotEmpty` ignore the listed values.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SetOp {
    Any,
    All,
    None,
    Empty,
    NotEmpty,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    Landscape,
    Portrait,
    Square,
    Panorama,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DateField {
    Added,
    Modified,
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
    /// A shuffled order that stays the same for one `seed`, so pages and
    /// range selections agree with each other.
    Random,
    /// When the file was last opened.
    Used,
    /// When the file arrived in 「インポート」.
    Imported,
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
    /// Shuffle for `Sort::Random`; ignored by the other orders.
    #[serde(default)]
    pub seed: i64,
}

fn mentions_trash(f: &Filter) -> bool {
    match f {
        Filter::Trash {} => true,
        Filter::All { rules } | Filter::Any { rules } => rules.iter().any(mentions_trash),
        Filter::Not { rule } => mentions_trash(rule),
        _ => false,
    }
}
/// Every search goes through here. Trashed files are left out unless the
/// filter asks for the trash, and emptied (purged) files are never returned.
fn scoped(q: &mut QueryBuilder<'_, Sqlite>, f: &Filter, color_exists: bool) -> Result<()> {
    q.push(if mentions_trash(f) {
        "a.purged=0 AND "
    } else {
        "a.deleted_ms IS NULL AND "
    });
    // Files of a plugin that is turned off stay registered but out of sight.
    q.push("a.format NOT IN (SELECT format FROM hidden_formats)
        AND (NOT EXISTS(SELECT 1 FROM external_copy_pending)
             OR NOT EXISTS(SELECT 1 FROM external_copy_pending p WHERE p.path=a.path AND p.identity=a.identity))
        AND (");
    predicate_with_color(q, f, 0, color_exists)?;
    q.push(")");
    Ok(())
}
pub(crate) fn predicate(q: &mut QueryBuilder<'_, Sqlite>, f: &Filter, depth: usize) -> Result<()> {
    if depth == 0 {
        scoped(q, f, false)
    } else {
        predicate_with_color(q, f, depth, false)
    }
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
                    .push_bind(fts_phrase(&text))
                    .push(" UNION ");
                annotation_candidates(q, &text);
                q.push(")");
            } else {
                q.push("(instr(a.search,")
                    .push_bind(text.clone())
                    .push(")>0 OR ");
                annotation_match(q, &text);
                q.push(")");
            }
        }
        Filter::Tag { value } => {
            ensure!(!value.contains(','), "タグにカンマは使えません");
            q.push("instr(',' || a.tags || ',',")
                .push_bind(format!(",{},", value.trim()))
                .push(")>0");
        }
        Filter::Format { value } => {
            q.push("a.format=").push_bind(format_name(value));
        }
        Filter::Trash {} => {
            q.push("a.deleted_ms IS NOT NULL");
        }
        Filter::Used {} => {
            q.push("a.used_ms IS NOT NULL");
        }
        Filter::Inbox {} => {
            q.push("a.inbox_ms IS NOT NULL");
        }
        Filter::Not { rule } => {
            q.push("NOT COALESCE(");
            predicate_with_color(q, rule, depth + 1, color_exists)?;
            q.push(",0)");
        }
        Filter::Name { op, value } => text_condition(q, "a.name", *op, value)?,
        Filter::Note { op, value } => text_condition(q, "a.note", *op, value)?,
        Filter::Tags { op, values } => {
            for value in values {
                ensure!(!value.contains(','), "タグにカンマは使えません");
            }
            set_condition(q, *op, values, "a.tags<>''", |q, value| {
                q.push("instr(',' || a.tags || ',',")
                    .push_bind(format!(",{},", value.trim()))
                    .push(")>0");
            })?;
        }
        Filter::Folders { op, ids } => {
            set_condition(
                q,
                *op,
                ids,
                "EXISTS(SELECT 1 FROM collection_assets ca WHERE ca.asset_id=a.id)",
                |q, id| {
                    q.push("a.id IN (WITH RECURSIVE tree(id) AS (SELECT id FROM collections WHERE id=")
                        .push_bind(id.clone())
                        .push(" UNION ALL SELECT c.id FROM collections c JOIN tree ON c.parent_id=tree.id) SELECT asset_id FROM collection_assets WHERE collection_id IN (SELECT id FROM tree))");
                },
            )?;
        }
        Filter::Formats { op, values } => {
            set_condition(q, *op, values, "a.format<>''", |q, value| {
                q.push("a.format=").push_bind(format_name(value));
            })?;
        }
        Filter::Kinds { values } => {
            ensure!(!values.is_empty(), "種類を1つ以上選んでください");
            let fonts: &[&str] = &["ttf", "otf"];
            q.push("(");
            for (i, kind) in values.iter().enumerate() {
                if i > 0 {
                    q.push(" OR ");
                }
                // The kind is derived from the extension, as in `asset_from_row`.
                let (extensions, negate) = match kind {
                    crate::MediaKind::Video => (crate::video::EXTENSIONS.to_vec(), false),
                    crate::MediaKind::Audio => (crate::audio::EXTENSIONS.to_vec(), false),
                    crate::MediaKind::Font => (fonts.to_vec(), false),
                    crate::MediaKind::Document => (crate::documents::TEXT.to_vec(), false),
                    crate::MediaKind::Sheet => (crate::documents::SHEETS.to_vec(), false),
                    crate::MediaKind::Image => (
                        [
                            crate::video::EXTENSIONS,
                            crate::audio::EXTENSIONS,
                            fonts,
                            crate::documents::TEXT,
                            crate::documents::SHEETS,
                        ]
                        .concat(),
                        true,
                    ),
                };
                // Plugin formats count as the kind their plugin gives them.
                let mut extensions: Vec<String> =
                    extensions.into_iter().map(str::to_string).collect();
                extensions.extend(crate::documents::plugin_extensions(if negate {
                    None
                } else {
                    Some(kind)
                }));
                q.push(if negate {
                    "a.format NOT IN ("
                } else {
                    "a.format IN ("
                });
                for (j, extension) in extensions.into_iter().enumerate() {
                    if j > 0 {
                        q.push(",");
                    }
                    q.push_bind(extension);
                }
                q.push(")");
            }
            q.push(")");
        }
        Filter::Shape { value } => {
            let ratio = "(1.0*a.width/NULLIF(a.height,0))";
            q.push(match value {
                Shape::Square => format!("{ratio} BETWEEN 0.95 AND 1.05"),
                Shape::Landscape => format!("{ratio}>1.05"),
                Shape::Portrait => format!("{ratio}<0.95"),
                Shape::Panorama => format!("({ratio}>=2.0 OR {ratio}<=0.5)"),
            });
        }
        Filter::Added { after, before }
        | Filter::Duration {
            min: after,
            max: before,
        } => {
            ensure!(
                after.is_finite() && before.is_finite() && *after >= 0.0 && after <= before,
                "数値範囲が正しくありません"
            );
            q.push(if matches!(f, Filter::Added { .. }) {
                "a.indexed_ms"
            } else {
                "a.duration_ms"
            })
            .push(" BETWEEN ")
            .push_bind(*after)
            .push(" AND ")
            .push_bind(*before);
        }
        Filter::Recent { field, days } => {
            ensure!(
                days.is_finite() && (0.0..=36500.0).contains(days),
                "日数が正しくありません"
            );
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_millis() as f64;
            q.push(match field {
                DateField::Added => "a.indexed_ms>=",
                DateField::Modified => "a.modified_ms>=",
            })
            .push_bind(now - days * 86_400_000.0);
        }
        Filter::Source { path } => {
            q.push("instr(a.path,")
                .push_bind(format!("{}\\", path.trim_end_matches('\\')))
                .push(")=1");
        }
        Filter::Directory { path } => {
            let prefix = format!("{}\\", path.trim_end_matches('\\'));
            q.push("(instr(a.path,")
                .push_bind(prefix.clone())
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

fn fts_phrase(text: &str) -> String {
    format!("\"{}\"", text.replace('"', "\"\""))
}

fn annotation_candidates(q: &mut QueryBuilder<'_, Sqlite>, text: &str) {
    q.push("SELECT matched.rowid FROM annotation_search JOIN annotations n ON n.rowid=annotation_search.rowid JOIN assets matched ON matched.id=n.asset_id WHERE annotation_search MATCH ")
        .push_bind(fts_phrase(text));
}

fn annotation_match(q: &mut QueryBuilder<'_, Sqlite>, text: &str) {
    if text.chars().count() >= 3 {
        q.push("a.id IN (SELECT n.asset_id FROM annotation_search JOIN annotations n ON n.rowid=annotation_search.rowid WHERE annotation_search MATCH ")
            .push_bind(fts_phrase(text))
            .push(")");
    } else {
        q.push("EXISTS(SELECT 1 FROM annotations n WHERE n.asset_id=a.id AND instr(n.search,")
            .push_bind(text.to_owned())
            .push(")>0)");
    }
}

fn collect_display_text(filter: &Filter, terms: &mut Vec<String>) {
    match filter {
        Filter::All { rules } => {
            for rule in rules {
                collect_display_text(rule, terms);
            }
        }
        Filter::Text { value } => {
            let term = normalized(value);
            if !term.is_empty() {
                terms.push(term);
            }
        }
        _ => {}
    }
}
fn format_name(value: &str) -> String {
    value
        .trim()
        .trim_start_matches('.')
        .to_lowercase()
        .replace("jpeg", "jpg")
        .replace("tiff", "tif")
}
fn text_condition(
    q: &mut QueryBuilder<'_, Sqlite>,
    column: &str,
    op: TextOp,
    value: &str,
) -> Result<()> {
    ensure!(value.len() <= 4096, "検索文字列が長すぎます");
    // LIKE folds ASCII case only, which is also how names are sorted.
    let escaped = value
        .replace('!', "!!")
        .replace('%', "!%")
        .replace('_', "!_");
    let (pattern, negate) = match op {
        TextOp::Empty => {
            q.push(column).push("=''");
            return Ok(());
        }
        TextOp::NotEmpty => {
            q.push(column).push("<>''");
            return Ok(());
        }
        TextOp::Contains => (format!("%{escaped}%"), false),
        TextOp::NotContains => (format!("%{escaped}%"), true),
        TextOp::Equals => (escaped, false),
        TextOp::StartsWith => (format!("{escaped}%"), false),
        TextOp::EndsWith => (format!("%{escaped}"), false),
    };
    q.push(column)
        .push(if negate { " NOT LIKE " } else { " LIKE " })
        .push_bind(pattern)
        .push(" ESCAPE '!'");
    Ok(())
}
/// Combines one condition per value. `present` is the SQL for "has any value at all".
fn set_condition<T>(
    q: &mut QueryBuilder<'_, Sqlite>,
    op: SetOp,
    values: &[T],
    present: &str,
    mut each: impl FnMut(&mut QueryBuilder<'_, Sqlite>, &T),
) -> Result<()> {
    ensure!(values.len() <= 100, "検索条件が多すぎます");
    match op {
        SetOp::Empty => {
            q.push("NOT ").push(present);
        }
        SetOp::NotEmpty => {
            q.push(present);
        }
        SetOp::Any | SetOp::All | SetOp::None => {
            ensure!(!values.is_empty(), "条件の値を1つ以上選んでください");
            q.push(if matches!(op, SetOp::None) {
                "NOT ("
            } else {
                "("
            });
            for (i, value) in values.iter().enumerate() {
                if i > 0 {
                    q.push(if matches!(op, SetOp::All) {
                        " AND "
                    } else {
                        " OR "
                    });
                }
                each(q, value);
            }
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
pub(crate) fn sort_value(request: &SearchRequest, alias: &str) -> String {
    match request.sort {
        Sort::Name => format!("{alias}.name COLLATE NOCASE"),
        Sort::Modified => format!("{alias}.modified_ms"),
        Sort::Added => format!("{alias}.indexed_ms"),
        Sort::Size => format!("{alias}.size"),
        Sort::Rating => format!("{alias}.rating"),
        Sort::Width => format!("{alias}.width"),
        Sort::Height => format!("{alias}.height"),
        Sort::AspectRatio => format!("(1.0*{alias}.width/NULLIF({alias}.height,0))"),
        // A multiplicative hash of the row number: cheap, stable for one seed,
        // and different for each seed. The seed is an integer, never text.
        Sort::Used => format!("{alias}.used_ms"),
        Sort::Imported => format!("{alias}.inbox_ms"),
        Sort::Random => {
            // The seed is scrambled here, then used as a multiplier and an XOR
            // mask modulo the prime 2^31-1, so each seed gives its own order
            // (not a rotation of one cycle). Each step maps distinct rows to
            // distinct values, and every product stays far below i64::MAX.
            let (multiplier, mask) = random_keys(request.seed);
            let spread = format!("(({alias}.rowid*{multiplier})%2147483647)");
            format!("(((({spread}|{mask})-({spread}&{mask}))*48271)%2147483647)")
        }
    }
}
pub(crate) fn order(q: &mut QueryBuilder<'_, Sqlite>, request: &SearchRequest) {
    q.push(" ORDER BY ")
        .push(sort_value(request, "a"))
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
/// Two 31-bit keys derived from the user's seed with splitmix64. The
/// multiplier is never 0, so it permutes rows rather than collapsing them.
fn random_keys(seed: i64) -> (i64, i64) {
    let mut state = seed as u64;
    let mut next = || {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    };
    let multiplier = (next() % 2_147_483_646) as i64 + 1;
    let mask = (next() & 0x7FFF_FFFF) as i64;
    (multiplier, mask)
}
fn sort_index(sort: &Sort) -> Option<&'static str> {
    Some(match sort {
        Sort::Name => "asset_name_nocase",
        Sort::Modified => "asset_modified",
        Sort::Added => "asset_indexed",
        Sort::Size => "asset_size",
        Sort::Rating => "asset_rating",
        Sort::Width => "asset_width",
        Sort::Height => "asset_height",
        Sort::AspectRatio => "asset_aspect",
        Sort::Random | Sort::Used | Sort::Imported => return None,
    })
}

#[derive(serde::Serialize, sqlx::FromRow, ts_rs::TS)]
pub struct ThumbnailUpdate {
    pub id: String,
    pub path: String,
    pub thumbnail: Option<String>,
    pub width: i64,
    pub height: i64,
    pub duration_ms: Option<f64>,
}

// Only a mandatory Used condition can opt into history. In particular,
/// a negated or optional Used condition cannot add records to normal search.
fn requires_used(filter: &Filter) -> bool {
    match filter {
        Filter::Used {} => true,
        Filter::All { rules } => rules.iter().any(requires_used),
        Filter::Any { rules } => !rules.is_empty() && rules.iter().all(requires_used),
        _ => false,
    }
}

fn external_matches(filter: &Filter, asset: &Asset) -> Option<bool> {
    Some(match filter {
        Filter::All { rules } | Filter::Any { rules } => {
            let all = matches!(filter, Filter::All { .. });
            let mut unknown = false;
            for rule in rules {
                match external_matches(rule, asset) {
                    Some(value) if value != all => return Some(value),
                    None => unknown = true,
                    _ => {}
                }
            }
            if unknown { return None; }
            all
        }
        Filter::Not { rule } => !external_matches(rule, asset)?,
        Filter::Used {} => true,
        Filter::Trash {} | Filter::Inbox {} => false,
        Filter::Text { value } => normalized(&format!("{} {}", asset.name, asset.path))
            .contains(&normalized(value)),
        Filter::Name { op, value } => {
            let name = asset.name.to_ascii_lowercase();
            let value = value.to_ascii_lowercase();
            match op {
                TextOp::Contains => name.contains(&value),
                TextOp::NotContains => !name.contains(&value),
                TextOp::Equals => name == value,
                TextOp::StartsWith => name.starts_with(&value),
                TextOp::EndsWith => name.ends_with(&value),
                TextOp::Empty => name.is_empty(),
                TextOp::NotEmpty => !name.is_empty(),
            }
        }
        Filter::Format { value } => external_format(asset) == format_name(value),
        Filter::Formats { op, values } => {
            let format = external_format(asset);
            let matches = |value: &String| format == format_name(value);
            match op {
                SetOp::Any => values.iter().any(matches),
                SetOp::None => !values.iter().any(matches),
                SetOp::All => values.iter().all(matches),
                SetOp::Empty => format.is_empty(),
                SetOp::NotEmpty => !format.is_empty(),
            }
        }
        Filter::Kinds { values } => values.contains(&asset.kind),
        Filter::Missing { value } => asset.missing == *value,
        Filter::Size { min, max } if !asset.missing => (*min..=*max).contains(&(asset.size as f64)),
        _ => return None,
    })
}

fn external_format(asset: &Asset) -> String {
    format_name(std::path::Path::new(&asset.path).extension().and_then(|ext| ext.to_str()).unwrap_or(""))
}

impl Catalog {
    async fn mixed_recent(&self, request: &SearchRequest) -> Result<Page> {
        let offset = request.offset.max(0);
        let mut tx = self.db.begin().await?;
        let mut count = QueryBuilder::new("SELECT count(*) FROM assets a WHERE ");
        predicate(&mut count, &request.filter, 0)?;
        let registered_total: i64 = count.build_query_scalar().fetch_one(&mut *tx).await?;
        let mut query = QueryBuilder::new(
            "SELECT a.id,a.path,a.name,a.tags,a.note,a.rating,a.width,a.height,a.size,
             a.missing,a.thumbnail,a.duration_ms,a.indexed_ms,a.modified_ms,a.used_ms
             FROM assets a WHERE ",
        );
        predicate(&mut query, &request.filter, 0)?;
        order(&mut query, request);
        query.push(" LIMIT ").push_bind(offset.saturating_add(256));
        let rows = query.build().fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let mut external = self.external_history().await?;
        external.retain(|asset| external_matches(&request.filter, asset) == Some(true));
        let total = registered_total + external.len() as i64;
        external.extend(rows.iter().map(asset_from_row));
        external.sort_unstable_by(|left, right| {
            let by_time = left.used_ms.unwrap_or_default().total_cmp(&right.used_ms.unwrap_or_default());
            let by_time = if request.descending { by_time.reverse() } else { by_time };
            by_time.then_with(|| left.id.cmp(&right.id))
        });
        Ok(Page { items: external.into_iter().skip(offset as usize).take(256).collect(), total })
    }

    pub async fn search(&self, request: SearchRequest) -> Result<Page> {
        self.search_with_total(request, None).await
    }

    /// Match the search order, including stable ties and the random seed.
    pub async fn tab_asset_index(&self, request: SearchRequest, id: &str) -> Result<Option<i64>> {
        let mixed = requires_used(&request.filter) && matches!(request.sort, Sort::Used);
        let mut query = QueryBuilder::new("SELECT position FROM (SELECT a.id,row_number() OVER (");
        order(&mut query, &request);
        query.push(")-1 AS position FROM ");
        if mixed {
            let mut external = self.external_history().await?;
            external.retain(|asset| external_matches(&request.filter, asset) == Some(true));
            query.push("(SELECT a.id,a.used_ms FROM assets a WHERE ");
            predicate(&mut query, &request.filter, 0)?;
            query
                .push(" UNION ALL SELECT json_extract(value,'$.id'),json_extract(value,'$.used_ms') FROM json_each(")
                .push_bind(serde_json::to_string(&external)?)
                .push(")) a");
        } else {
            query.push("assets a WHERE ");
            predicate(&mut query, &request.filter, 0)?;
        }
        query.push(") WHERE id=").push_bind(id);
        Ok(query.build_query_scalar().fetch_optional(&self.db).await?)
    }

    /// Later pages can use the count obtained by the first page of this result.
    pub async fn search_with_total(&self, request: SearchRequest, known_total: Option<i64>) -> Result<Page> {
        if requires_used(&request.filter) && matches!(request.sort, Sort::Used) {
            return self.mixed_recent(&request).await;
        }
        let mut tx = self.db.begin().await?;
        let total = if let Some(total) = known_total.filter(|total| request.offset > 0 && *total >= 0) {
            total
        } else {
            let mut count = QueryBuilder::new("SELECT count(*) FROM assets a");
            if numeric_only(&request.filter, 0) {
                count.push(" INDEXED BY asset_numeric");
            }
            count.push(" WHERE ");
            predicate(&mut count, &request.filter, 0)?;
            // Count indexed candidates directly only if nothing is hidden.
            let any_trashed: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM asset_search_stats
                 WHERE trashed>0 OR (total>0 AND format IN (SELECT format FROM hidden_formats)))
                 OR EXISTS(SELECT 1 FROM external_copy_pending)",
            )
            .fetch_one(&mut *tx)
            .await?;
            match single_rule(&request.filter).filter(|_| !any_trashed) {
                Some(Filter::Color { hex, tolerance }) => {
                    count = QueryBuilder::new("SELECT count(DISTINCT c.asset_id) FROM asset_colors c INDEXED BY asset_color_asset_lab WHERE ");
                    color_condition(&mut count, hex, *tolerance)?;
                }
                Some(Filter::Text { value }) if normalized(value).chars().count() >= 3 => {
                    let text = normalized(value);
                    count = QueryBuilder::new(
                        "SELECT count(*) FROM (SELECT rowid FROM asset_search WHERE asset_search MATCH ",
                    );
                    count.push_bind(fts_phrase(&text)).push(" UNION ");
                    annotation_candidates(&mut count, &text);
                    count.push(")");
                }
                _ => {}
            }
            count
                .build_query_scalar::<i64>()
                .fetch_one(&mut *tx)
                .await?
        };
        let mut color_exists = false;
        if total > 0 && matches!(single_rule(&request.filter), Some(Filter::Color { .. })) {
            let all: i64 = sqlx::query_scalar("SELECT coalesce(sum(total), 0) FROM asset_search_stats")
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
        let mut query = QueryBuilder::new("SELECT a.id,a.path,a.name,a.tags,a.note,a.rating,a.width,a.height,a.size,a.missing,a.thumbnail,a.duration_ms,a.indexed_ms,a.modified_ms,a.used_ms");
        let mut terms = Vec::new();
        collect_display_text(&request.filter, &mut terms);
        if !terms.is_empty() {
            query.push(",(");
            for (index, term) in terms.iter().enumerate() {
                if index > 0 {
                    query.push(" OR ");
                }
                annotation_match(&mut query, term);
            }
            query.push(") AS annotation_match");
        }
        query.push(" FROM assets a JOIN (SELECT a.rowid AS selected_rowid FROM assets a");
        // For broad matches, walk the sort index until the requested page is
        // filled instead of fetching and sorting thousands of full records.
        // Sparse matches keep SQLite's selective filter-index plan.
        if let Some(index) = sort_index(&request.sort).filter(|_| total >= 4096) {
            query.push(" INDEXED BY ").push(index);
        }
        query.push(" WHERE ");
        scoped(&mut query, &request.filter, color_exists)?;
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
    pub async fn thumbnail_updates(&self, ids: Vec<String>) -> Result<Vec<ThumbnailUpdate>> {
        ensure!(ids.len() <= 512, "サムネイルは一度に512件まで取得できます");
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut query = QueryBuilder::new(
            "SELECT id,path,thumbnail,width,height,duration_ms FROM assets WHERE id IN (",
        );
        let mut values = query.separated(",");
        for id in ids {
            values.push_bind(id);
        }
        values.push_unseparated(")");
        Ok(query.build_query_as().fetch_all(&self.db).await?)
    }

    /// Number of files matching a filter, for previews and sidebar counts.
    pub async fn count(&self, filter: &Filter) -> Result<i64> {
        let mut query = QueryBuilder::new("SELECT count(*) FROM assets a WHERE ");
        predicate(&mut query, filter, 0)?;
        Ok(query.build_query_scalar().fetch_one(&self.db).await?)
    }
    pub async fn matching_ids(&self, filter: &Filter) -> Result<Vec<String>> {
        let mut query = QueryBuilder::new("SELECT a.id FROM assets a WHERE ");
        predicate(&mut query, filter, 0)?;
        Ok(query.build_query_scalar().fetch_all(&self.db).await?)
    }
}
pub(crate) fn asset_from_row(r: &sqlx::sqlite::SqliteRow) -> Asset {
    let path: String = r.get("path");
    let kind = crate::documents::kind_of(std::path::Path::new(&path));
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
        indexed_ms: r.try_get("indexed_ms").unwrap_or(0.),
        modified_ms: r.try_get("modified_ms").unwrap_or(0.),
        used_ms: r.try_get("used_ms").unwrap_or(None),
        annotation_match: r.try_get("annotation_match").unwrap_or(false),
    }
}
