use crate::{
    normalized,
    search::{order, predicate, sort_value, Filter, SearchRequest},
    Catalog,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Row, Sqlite};
use std::collections::{BTreeMap, HashSet};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct SelectionRange {
    pub start: i64,
    pub end: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Selection {
    Ids {
        ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        filter: Option<Filter>,
    },
    Query {
        request: SearchRequest,
        ranges: Option<Vec<SelectionRange>>,
        excluded: Vec<String>,
        included: Vec<String>,
    },
    Frozen {
        key: String,
        excluded: Vec<String>,
        included: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        filter: Option<Filter>,
    },
}
#[derive(Clone, Serialize, TS)]
pub struct SelectionSummary {
    pub count: u32,
    pub first_id: Option<String>,
}

#[derive(Default, Serialize, TS)]
pub struct SelectionInfo {
    pub count: u32,
    pub tags: BTreeMap<String, u32>,
    pub formats: BTreeMap<String, u32>,
    pub collections: BTreeMap<String, u32>,
    pub rating: Option<i32>,
    pub size: i64,
    pub widths: Option<[i64; 2]>,
    pub heights: Option<[i64; 2]>,
    pub indexed: Option<[f64; 2]>,
}

fn include_in_range<T: Copy + PartialOrd>(range: &mut Option<[T; 2]>, value: T) {
    let [min, max] = range.get_or_insert([value, value]);
    if value < *min {
        *min = value;
    }
    if value > *max {
        *max = value;
    }
}

#[cfg(test)]
mod inspector_tests {
    use super::*;

    #[tokio::test]
    async fn counts_tags_and_undoes_only_changed_ids() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cat = Catalog::open(dir.path()).await?;
        sqlx::raw_sql(
            "INSERT INTO assets(id,path,name,tags,format,rating,size,width,height,indexed_ms) VALUES
             ('a','a.png','a','both,solo,solo','png',4,100,120,60,1000),
             ('b','b.svg','b','both','svg',0,200,110,90,2000)",
        )
        .execute(&cat.db)
        .await?;
        let selection = Selection::Ids {
            ids: vec!["a".into(), "b".into()],
            filter: None,
        };
        let info = cat.selection_info(&selection).await?;
        assert_eq!(info.count, 2);
        assert_eq!(info.size, 300);
        assert_eq!(info.widths, Some([110, 120]));
        assert_eq!(info.indexed, Some([1000., 2000.]));
        assert_eq!(info.rating, None);
        assert_eq!(info.tags["both"], 2);
        assert_eq!(info.tags["solo"], 1);
        assert_eq!(cat.selection_format_ids(&selection, "svg").await?, ["b"]);
        let changed = cat.set_selection_tag(&selection, "solo", true).await?;
        assert_eq!(changed, ["b"]);
        assert_eq!(cat.selection_info(&selection).await?.tags["solo"], 2);
        cat.set_selection_tag(&Selection::Ids { ids: changed, filter: None }, "solo", false)
            .await?;
        assert_eq!(cat.selection_info(&selection).await?.tags["solo"], 1);
        assert_eq!(cat.asset("b").await?.tags, "both");
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TagChange {
    Add { values: Vec<String> },
    Remove { values: Vec<String> },
    Replace { values: Vec<String> },
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS)]
pub struct MetadataPatch {
    pub name: Option<String>,
    pub tags: Option<TagChange>,
    pub note: Option<String>,
    pub rating: Option<i64>,
}

fn binds(q: &mut QueryBuilder<'_, Sqlite>, ids: &[String]) {
    let mut separated = q.separated(",");
    for id in ids {
        separated.push_bind(id.clone());
    }
    separated.push_unseparated(")");
}
fn tags(value: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    value
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty() && seen.insert((*s).to_string()))
        .map(str::to_owned)
        .collect()
}
fn ordered_pair(request: &SearchRequest, left: &str, right: &str) -> String {
    let l = sort_value(request, left);
    let r = sort_value(request, right);
    let (comparison, null_order) = if request.descending {
        (">", format!("({l}) IS NOT NULL AND ({r}) IS NULL"))
    } else {
        ("<", format!("({l}) IS NULL AND ({r}) IS NOT NULL"))
    };
    // SQLite sorts NULL first in ASC, last in DESC. IDs stay ascending in ties,
    // including NOCASE-equivalent names and two unknown aspect ratios.
    format!("((({l}) {comparison} ({r})) OR (({l}) IS ({r}) AND {left}.id<={right}.id) OR ({null_order}))")
}
impl Catalog {
    /// Aggregate the full selection, including items outside the loaded page.
    pub async fn selection_info(&self, selection: &Selection) -> Result<SelectionInfo> {
        let _guard = self.mutation_gate.read().await;
        let ids = self.resolve_selection(selection).await?;
        let mut tx = self.db.begin().await?;
        let mut info = SelectionInfo::default();
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new(
                "SELECT format,rating,tags,size,width,height,indexed_ms FROM assets WHERE id IN (",
            );
            binds(&mut q, chunk);
            for row in q.build().fetch_all(&mut *tx).await? {
                let rating = row.get("rating");
                if info.count == 0 {
                    info.rating = Some(rating);
                } else if info.rating != Some(rating) {
                    info.rating = None;
                }
                info.count += 1;
                *info.formats.entry(row.get("format")).or_default() += 1;
                for tag in tags(row.get("tags")) {
                    *info.tags.entry(tag).or_default() += 1;
                }
                info.size += row.get::<i64, _>("size");
                let w = row.get("width");
                let h = row.get("height");
                if w > 0 && h > 0 {
                    include_in_range(&mut info.widths, w);
                    include_in_range(&mut info.heights, h);
                }
                let date = row.get("indexed_ms");
                if date > 0. {
                    include_in_range(&mut info.indexed, date);
                }
            }
            let mut q = QueryBuilder::new(
                "SELECT collection_id,count(*) FROM collection_assets WHERE asset_id IN (",
            );
            binds(&mut q, chunk);
            q.push(" GROUP BY collection_id");
            for (id, count) in q
                .build_query_as::<(String, u32)>()
                .fetch_all(&mut *tx)
                .await?
            {
                *info.collections.entry(id).or_default() += count;
            }
        }
        tx.commit().await?;
        Ok(info)
    }

    pub async fn selection_format_ids(
        &self,
        selection: &Selection,
        format: &str,
    ) -> Result<Vec<String>> {
        let _guard = self.mutation_gate.read().await;
        let ids = self.resolve_selection(selection).await?;
        let mut matched = HashSet::new();
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new("SELECT id FROM assets WHERE format=");
            q.push_bind(format).push(" AND id IN (");
            binds(&mut q, chunk);
            matched.extend(q.build_query_scalar::<String>().fetch_all(&self.db).await?);
        }
        Ok(ids.into_iter().filter(|id| matched.contains(id)).collect())
    }

    /// The selected files the pop-out viewer window can show, in selection
    /// order. Missing files are left out.
    pub async fn selection_viewer_ids(&self, selection: &Selection) -> Result<Vec<String>> {
        let _guard = self.mutation_gate.read().await;
        let ids = self.resolve_selection(selection).await?;
        let mut matched = HashSet::new();
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new("SELECT id,path FROM assets WHERE missing=0 AND id IN (");
            binds(&mut q, chunk);
            for row in q.build().fetch_all(&self.db).await? {
                let path: String = row.get("path");
                if crate::documents::opens_in_viewer_window(std::path::Path::new(&path)) {
                    matched.insert(row.get::<String, _>("id"));
                }
            }
        }
        Ok(ids.into_iter().filter(|id| matched.contains(id)).collect())
    }

    /// Change one tag, returning only the IDs whose membership changed.
    pub async fn set_selection_tag(
        &self,
        selection: &Selection,
        tag: &str,
        add: bool,
    ) -> Result<Vec<String>> {
        let tag = tag.trim();
        ensure!(
            !tag.is_empty() && !tag.contains(','),
            "タグにカンマや空の名前は使えません"
        );
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(selection).await?;
        let mut tx = self.db.begin().await?;
        let mut changed = Vec::new();
        for chunk in ids.chunks(500) {
            let mut q =
                QueryBuilder::new("SELECT id,path,name,tags,note FROM assets WHERE id IN (");
            binds(&mut q, chunk);
            for row in q.build().fetch_all(&mut *tx).await? {
                let mut new_tags = tags(row.get("tags"));
                if new_tags.iter().any(|name| name == tag) == add {
                    continue;
                }
                if add {
                    new_tags.push(tag.to_owned());
                } else {
                    new_tags.retain(|name| name != tag);
                }
                let new_tags = new_tags.join(",");
                let id: String = row.get("id");
                let name: &str = row.get("name");
                let path: &str = row.get("path");
                let note: &str = row.get("note");
                sqlx::query("UPDATE assets SET tags=?,search=? WHERE id=?")
                    .bind(&new_tags)
                    .bind(normalized(&format!("{name} {path} {new_tags} {note}")))
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                changed.push(id);
            }
        }
        tx.commit().await?;
        Ok(changed)
    }

    pub async fn selection_preview(&self, selection: Selection) -> Result<Vec<crate::Asset>> {
        let ids = self.resolve_selection(&selection).await?;
        let mut items = Vec::new();
        for id in ids.into_iter().take(8) {
            items.push(self.asset(&id).await?);
        }
        Ok(items)
    }
    pub async fn freeze_range(
        &self,
        request: SearchRequest,
        anchor_id: String,
        target_id: String,
        add_to: Option<Selection>,
    ) -> Result<Selection> {
        let _guard = self.mutation_gate.read().await;
        // Both reads share one SQLite snapshot. Compare ordering keys inside
        // SQLite, transferring only the chosen IDs rather than every result.
        let mut tx = self.db.begin().await?;
        let mut q = QueryBuilder::new("SELECT id FROM assets WHERE id IN (");
        q.push_bind(anchor_id.clone())
            .push(",")
            .push_bind(target_id.clone())
            .push(")");
        let endpoints: Vec<String> = q.build_query_scalar().fetch_all(&mut *tx).await?;
        ensure!(
            endpoints.contains(&anchor_id),
            "範囲の開始画像が変わっています。選択をやり直してください"
        );
        ensure!(
            endpoints.contains(&target_id),
            "範囲の終了画像が変わっています。選択をやり直してください"
        );
        let mut q = QueryBuilder::new(
            "SELECT a.id FROM assets start, assets finish, assets a WHERE start.id=",
        );
        q.push_bind(anchor_id.clone())
            .push(" AND finish.id=")
            .push_bind(target_id.clone())
            .push(" AND (");
        predicate(&mut q, &request.filter, 0)?;
        q.push(") AND ((")
            .push(ordered_pair(&request, "start", "a"))
            .push(" AND ")
            .push(ordered_pair(&request, "a", "finish"))
            .push(") OR (")
            .push(ordered_pair(&request, "finish", "a"))
            .push(" AND ")
            .push(ordered_pair(&request, "a", "start"))
            .push("))");
        order(&mut q, &request);
        let selected: Vec<String> = q.build_query_scalar().fetch_all(&mut *tx).await?;
        ensure!(
            selected.contains(&anchor_id),
            "範囲の開始画像が変わっています。選択をやり直してください"
        );
        ensure!(
            selected.contains(&target_id),
            "範囲の終了画像が変わっています。選択をやり直してください"
        );
        tx.commit().await?;
        if let Some(Selection::Query {
            request,
            ranges: None,
            excluded,
            included,
        }) = add_to.clone()
        {
            let selected: HashSet<_> = selected.iter().collect();
            return Ok(Selection::Query {
                request,
                ranges: None,
                excluded: excluded
                    .into_iter()
                    .filter(|id| !selected.contains(id))
                    .collect(),
                included,
            });
        }
        let keep_frozen = matches!(&add_to, Some(Selection::Frozen { .. }));
        let mut result = if let Some(previous) = add_to {
            self.resolve_selection(&previous).await?
        } else {
            vec![]
        };
        let mut seen: HashSet<_> = result.iter().cloned().collect();
        for id in selected {
            if seen.insert(id.clone()) {
                result.push(id);
            }
        }
        let selection = Selection::Ids { ids: result, filter: None };
        if keep_frozen {
            drop(_guard);
            return self.freeze_tab_selection(selection).await;
        }
        Ok(selection)
    }
    /// The formats (extensions) among the selected files, for menus that
    /// depend on them, such as plugins for some formats only.
    pub async fn selection_formats(&self, selection: &Selection) -> Result<Vec<String>> {
        // A whole search result (select all): straight from SQL.
        if let Selection::Query {
            request,
            ranges: None,
            excluded,
            included,
        } = selection
        {
            if included.is_empty() && excluded.len() <= 500 {
                let mut q = QueryBuilder::new("SELECT DISTINCT a.format FROM assets a WHERE ");
                predicate(&mut q, &request.filter, 0)?;
                if !excluded.is_empty() {
                    q.push(" AND a.id NOT IN (");
                    binds(&mut q, excluded);
                }
                q.push(" ORDER BY a.format");
                return Ok(q.build_query_scalar().fetch_all(&self.db).await?);
            }
        }
        let ids = self.resolve_selection(selection).await?;
        let mut formats = std::collections::BTreeSet::new();
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new("SELECT DISTINCT format FROM assets WHERE id IN (");
            binds(&mut q, chunk);
            formats.extend(q.build_query_scalar::<String>().fetch_all(&self.db).await?);
        }
        Ok(formats.into_iter().collect())
    }
    /// The first `limit` selected files in order, without resolving the
    /// whole selection (which may be every file of a large library).
    pub async fn selection_head(&self, selection: &Selection, limit: usize) -> Result<Vec<String>> {
        match selection {
            Selection::Ids { ids, filter: None } => {
                let mut seen = HashSet::new();
                let ids: Vec<String> = ids
                    .iter()
                    .filter(|id| seen.insert((*id).clone()))
                    .take(limit)
                    .cloned()
                    .collect();
                self.resolve_selection(&Selection::Ids { ids, filter: None }).await
            }
            Selection::Query {
                request,
                ranges: None,
                excluded,
                included,
            } if excluded.len() <= 500 => {
                let mut q = QueryBuilder::new("SELECT a.id FROM assets a WHERE ");
                predicate(&mut q, &request.filter, 0)?;
                if !excluded.is_empty() {
                    q.push(" AND a.id NOT IN (");
                    binds(&mut q, excluded);
                }
                order(&mut q, request);
                q.push(" LIMIT ").push_bind(limit as i64);
                let mut ids: Vec<String> = q.build_query_scalar().fetch_all(&self.db).await?;
                if ids.len() < limit && !included.is_empty() {
                    let mut seen: HashSet<String> = ids.iter().cloned().collect();
                    let excluded: HashSet<_> = excluded.iter().collect();
                    for chunk in included.chunks(500) {
                        let mut q = QueryBuilder::new("SELECT id FROM assets WHERE id IN (");
                        binds(&mut q, chunk);
                        let rows: Vec<String> = q.build_query_scalar().fetch_all(&self.db).await?;
                        // In the order they were added, as resolve_selection has them.
                        let rows: HashSet<String> = rows.into_iter().collect();
                        for id in chunk {
                            if rows.contains(id)
                                && !excluded.contains(id)
                                && seen.insert(id.clone())
                            {
                                ids.push(id.clone());
                            }
                        }
                        if ids.len() >= limit {
                            break;
                        }
                    }
                    ids.truncate(limit);
                }
                Ok(ids)
            }
            _ => {
                let mut ids = self.resolve_selection(selection).await?;
                ids.truncate(limit);
                Ok(ids)
            }
        }
    }
    pub async fn resolve_selection(&self, selection: &Selection) -> Result<Vec<String>> {
        match selection {
            Selection::Frozen { key, excluded, included, filter } => {
                self.resolve_frozen_tab_selection(key, excluded, included, filter.as_ref()).await
            }
            Selection::Ids { ids, filter } => {
                ensure!(ids.len() <= 1_000_000, "選択件数が多すぎます");
                if let Some(filter) = filter {
                    return self.scoped_selection_ids(ids, filter).await;
                }
                let mut seen = HashSet::new();
                let ids: Vec<_> = ids
                    .iter()
                    .filter(|id| seen.insert((*id).clone()))
                    .cloned()
                    .collect();
                let mut found = HashSet::new();
                for chunk in ids.chunks(500) {
                    let mut q = QueryBuilder::new("SELECT id FROM assets WHERE id IN (");
                    binds(&mut q, chunk);
                    let rows: Vec<String> = q.build_query_scalar().fetch_all(&self.db).await?;
                    found.extend(rows);
                }
                ensure!(
                    found.len() == ids.len(),
                    "一部の画像の登録情報が変わっています。選択をやり直してください"
                );
                Ok(ids)
            }
            Selection::Query {
                request,
                ranges,
                excluded,
                included,
            } => {
                ensure!(
                    excluded.len() <= 100_000 && included.len() <= 100_000,
                    "選択の指定が多すぎます"
                );
                let mut q = QueryBuilder::new("SELECT id FROM (SELECT a.id,row_number() OVER (");
                order(&mut q, request);
                q.push(")-1 AS position FROM assets a WHERE ");
                predicate(&mut q, &request.filter, 0)?;
                q.push(") chosen WHERE ");
                if let Some(ranges) = ranges {
                    ensure!(ranges.len() <= 100, "選択範囲が多すぎます");
                    q.push("(");
                    if ranges.is_empty() {
                        q.push("0");
                    }
                    for (i, range) in ranges.iter().enumerate() {
                        ensure!(
                            range.start >= 0 && range.end >= range.start,
                            "選択範囲が正しくありません"
                        );
                        if i > 0 {
                            q.push(" OR ");
                        }
                        q.push("position BETWEEN ")
                            .push_bind(range.start)
                            .push(" AND ")
                            .push_bind(range.end);
                    }
                    q.push(")");
                } else {
                    q.push("1");
                }
                // Exclusions stay out of SQL's variable limit even for very large selections.
                q.push(" ORDER BY position");
                let excluded: HashSet<_> = excluded.iter().collect();
                let mut ids: Vec<String> = q.build_query_scalar().fetch_all(&self.db).await?;
                ids.retain(|id| !excluded.contains(id));
                let mut seen: HashSet<String> = ids.iter().cloned().collect();
                for chunk in included.chunks(500) {
                    if chunk.is_empty() {
                        continue;
                    }
                    let mut q = QueryBuilder::new("SELECT id FROM assets WHERE id IN (");
                    binds(&mut q, chunk);
                    let rows: Vec<String> = q.build_query_scalar().fetch_all(&self.db).await?;
                    // In the order they were added.
                    let rows: HashSet<String> = rows.into_iter().collect();
                    for id in chunk {
                        if rows.contains(id) && !excluded.contains(id) && seen.insert(id.clone()) {
                            ids.push(id.clone());
                        }
                    }
                }
                Ok(ids)
            }
        }
    }
    pub async fn selection_summary(&self, selection: &Selection) -> Result<SelectionSummary> {
        let _guard = self.mutation_gate.read().await;
        if let Selection::Frozen { key, excluded, included, filter } = selection {
            if excluded.is_empty() && included.is_empty() {
                let mut query = QueryBuilder::new(
                    "WITH chosen AS (
                        SELECT s.asset_id,s.ordinal FROM tab_selection_asset s
                        JOIN assets a ON a.id=s.asset_id WHERE s.selection_key=",
                );
                query.push_bind(key).push(" AND a.purged=0");
                if let Some(filter) = filter {
                    query.push(" AND (");
                    predicate(&mut query, filter, 0)?;
                    query.push(")");
                }
                query.push(") SELECT count(*),(SELECT asset_id FROM chosen ORDER BY ordinal LIMIT 1) FROM chosen");
                let (count, first_id) = query.build_query_as().fetch_one(&self.db).await?;
                return Ok(SelectionSummary { count, first_id });
            }
        }
        if let Selection::Query {
            request,
            ranges: None,
            excluded,
            included,
        } = selection
        {
            if included.is_empty() && excluded.len() <= 500 {
                let build = |prefix: &str| -> Result<QueryBuilder<'static, Sqlite>> {
                    let mut q = QueryBuilder::new(prefix.to_owned());
                    predicate(&mut q, &request.filter, 0)?;
                    if !excluded.is_empty() {
                        q.push(" AND a.id NOT IN (");
                        binds(&mut q, excluded);
                    }
                    Ok(q)
                };
                let mut tx = self.db.begin().await?;
                let count: i64 = build("SELECT count(*) FROM assets a WHERE ")?
                    .build_query_scalar()
                    .fetch_one(&mut *tx)
                    .await?;
                let mut first = build("SELECT a.id FROM assets a WHERE ")?;
                order(&mut first, request);
                first.push(" LIMIT 1");
                let first_id = first.build_query_scalar().fetch_optional(&mut *tx).await?;
                tx.commit().await?;
                return Ok(SelectionSummary {
                    count: count as u32,
                    first_id,
                });
            }
        }
        let ids = self.resolve_selection(selection).await?;
        Ok(SelectionSummary {
            count: ids.len() as u32,
            first_id: ids.first().cloned(),
        })
    }
    /// Sets a rating in one transaction, returning the previous ratings grouped by value.
    pub async fn rate_selection(
        &self,
        selection: Selection,
        rating: i32,
    ) -> Result<Vec<Vec<String>>> {
        ensure!((0..=5).contains(&rating), "評価は0〜5です");
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(&selection).await?;
        let mut previous = vec![Vec::new(); 6];
        let mut tx = self.db.begin().await?;
        for chunk in ids.chunks(500) {
            let mut query = QueryBuilder::new("UPDATE assets SET rating=");
            query
                .push_bind(rating)
                .push(" WHERE rating<>")
                .push_bind(rating)
                .push(" AND id IN (");
            binds(&mut query, chunk);
            // UPDATE RETURNING only exposes the new values. Read the old ones in
            // the same transaction while the catalog mutation gate is held.
            let mut select = QueryBuilder::new("SELECT id,rating FROM assets WHERE rating<>");
            select.push_bind(rating).push(" AND id IN (");
            binds(&mut select, chunk);
            for row in select.build().fetch_all(&mut *tx).await? {
                let old: i32 = row.get("rating");
                if let Some(group) = previous.get_mut(old as usize) {
                    group.push(row.get::<String, _>("id"));
                }
            }
            query.build().execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(previous)
    }

    pub async fn undo_rating(&self, expected: i32, previous: Vec<Vec<String>>) -> Result<u32> {
        ensure!(
            (0..=5).contains(&expected) && previous.len() == 6,
            "評価は0〜5です"
        );
        let _guard = self.mutation_gate.write().await;
        let mut tx = self.db.begin().await?;
        let mut changed = 0;
        for (rating, ids) in previous.iter().enumerate() {
            for chunk in ids.chunks(500) {
                let mut query = QueryBuilder::new("UPDATE assets SET rating=");
                query
                    .push_bind(rating as i32)
                    .push(" WHERE rating=")
                    .push_bind(expected)
                    .push(" AND id IN (");
                binds(&mut query, chunk);
                changed += query.build().execute(&mut *tx).await?.rows_affected();
            }
        }
        tx.commit().await?;
        Ok(changed as u32)
    }

    pub async fn update_selection(
        &self,
        selection: Selection,
        patch: MetadataPatch,
    ) -> Result<u32> {
        ensure!(
            patch.name.is_some()
                || patch.tags.is_some()
                || patch.note.is_some()
                || patch.rating.is_some(),
            "変更する項目を選択してください"
        );
        if let Some(rating) = patch.rating {
            ensure!((0..=5).contains(&rating), "評価は0〜5です");
        }
        if let Some(name) = &patch.name {
            ensure!(
                !name.trim().is_empty() && name.len() <= 4096,
                "表示名を入力してください"
            );
        }
        if let Some(change) = &patch.tags {
            let values = match change {
                TagChange::Add { values }
                | TagChange::Remove { values }
                | TagChange::Replace { values } => values,
            };
            ensure!(
                values
                    .iter()
                    .all(|s| !s.contains(',') && !s.trim().is_empty()),
                "タグにカンマや空の名前は使えません"
            );
        }
        let _guard = self.mutation_gate.write().await;
        let ids = self.resolve_selection(&selection).await?;
        ensure!(!ids.is_empty(), "画像を選択してください");
        let mut tx = self.db.begin().await?;
        for chunk in ids.chunks(500) {
            let mut q =
                QueryBuilder::new("SELECT id,path,name,tags,note,rating FROM assets WHERE id IN (");
            binds(&mut q, chunk);
            let rows = q.build().fetch_all(&mut *tx).await?;
            for row in rows {
                let id: String = row.get("id");
                let path: String = row.get("path");
                let name = patch.name.clone().unwrap_or_else(|| row.get("name"));
                let note = patch.note.clone().unwrap_or_else(|| row.get("note"));
                let rating = patch.rating.unwrap_or_else(|| row.get("rating"));
                let old_tags: String = row.get("tags");
                let new_tags = match &patch.tags {
                    None => old_tags,
                    Some(TagChange::Replace { values }) => tags(&values.join(",")).join(","),
                    Some(TagChange::Add { values }) => {
                        tags(&format!("{old_tags},{}", values.join(","))).join(",")
                    }
                    Some(TagChange::Remove { values }) => {
                        let remove: HashSet<_> = values.iter().map(|s| s.trim()).collect();
                        tags(&old_tags)
                            .into_iter()
                            .filter(|t| !remove.contains(t.as_str()))
                            .collect::<Vec<_>>()
                            .join(",")
                    }
                };
                sqlx::query("UPDATE assets SET name=?,tags=?,note=?,rating=?,search=? WHERE id=?")
                    .bind(&name)
                    .bind(&new_tags)
                    .bind(&note)
                    .bind(rating)
                    .bind(normalized(&format!("{name} {path} {new_tags} {note}")))
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        Ok(ids.len() as u32)
    }
    pub async fn assign_selection(
        &self,
        id: String,
        selection: Selection,
        remove: bool,
    ) -> Result<u32> {
        let _guard = self.mutation_gate.write().await;
        let row = sqlx::query("SELECT filter FROM collections WHERE id=?")
            .bind(&id)
            .fetch_one(&self.db)
            .await?;
        ensure!(
            row.get::<Option<String>, _>("filter").is_none(),
            "スマートフォルダの内容は条件で決まります"
        );
        let ids = self.resolve_selection(&selection).await?;
        let mut tx = self.db.begin().await?;
        for chunk in ids.chunks(500) {
            let mut q = QueryBuilder::new(if remove {
                "DELETE FROM collection_assets WHERE collection_id="
            } else {
                "INSERT OR IGNORE INTO collection_assets(collection_id,asset_id) SELECT "
            });
            q.push_bind(id.clone()).push(if remove {
                " AND asset_id IN ("
            } else {
                ",id FROM assets WHERE id IN ("
            });
            binds(&mut q, chunk);
            q.build().execute(&mut *tx).await?;
        }
        if !remove {
            // Put in a folder, so it has been sorted out of 「インポート」.
            crate::inbox::leave(&mut tx, &ids).await?;
        }
        tx.commit().await?;
        Ok(ids.len() as u32)
    }
}
