use crate::{
    search::{asset_from_row, order, predicate, Filter},
    selection::Selection,
    Asset, Catalog,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{QueryBuilder, Sqlite, SqlitePool};
use std::{collections::HashSet, path::Path};
use ts_rs::TS;

#[derive(Clone, Copy, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TabScope {
    Explorer,
    Reader,
}

impl TabScope {
    fn key(self) -> &'static str {
        match self {
            Self::Explorer => "explorer",
            Self::Reader => "reader",
        }
    }
}

#[derive(Serialize, TS)]
pub struct TabFileLocation {
    pub folder: String,
    pub id: Option<String>,
}

#[derive(Serialize, TS)]
pub struct ReaderCandidate {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: crate::MediaKind,
    pub identity: Option<String>,
}

pub(crate) async fn remove_unsaved_selections(db: &SqlitePool) -> Result<()> {
    sqlx::query("DELETE FROM tab_selection WHERE saved=0")
        .execute(db)
        .await?;
    sqlx::query(
        "DELETE FROM reader_external WHERE id NOT IN (
            SELECT json_extract(value,'$.fileId')
            FROM json_each(COALESCE((SELECT state FROM tab_state WHERE scope='reader' AND json_valid(state)),'{}'),'$.tabs')
            WHERE CASE WHEN type='object' THEN json_type(value,'$.fileId')='text' ELSE 0 END
         )",
    )
    .execute(db)
    .await?;
    Ok(())
}

fn frozen(key: String) -> Selection {
    Selection::Frozen {
        key,
        excluded: vec![],
        included: vec![],
        filter: None,
    }
}

fn append_scope(query: &mut QueryBuilder<'_, Sqlite>, filter: Option<&Filter>) -> Result<()> {
    if let Some(filter) = filter {
        query.push(" AND (");
        predicate(query, filter, 0)?;
        query.push(")");
    }
    Ok(())
}

fn frozen_rows(
    query: &mut QueryBuilder<'_, Sqlite>,
    key: &str,
    excluded: &[String],
    included: &[String],
    filter: Option<&Filter>,
) -> Result<()> {
    ensure!(
        excluded.len() <= 100_000 && included.len() <= 100_000,
        "選択の指定が多すぎます"
    );
    query.push("SELECT a.id FROM (SELECT asset_id,0 AS added,ordinal FROM tab_selection_asset WHERE selection_key=")
        .push_bind(key.to_owned());
    if !included.is_empty() {
        query
            .push(" UNION ALL SELECT j.value,1,min(j.key) FROM json_each(")
            .push_bind(serde_json::to_string(included)?)
            .push(") j WHERE NOT EXISTS(SELECT 1 FROM tab_selection_asset s WHERE s.selection_key=")
            .push_bind(key.to_owned())
            .push(" AND s.asset_id=j.value) GROUP BY j.value");
    }
    query.push(") chosen JOIN assets a ON a.id=chosen.asset_id WHERE a.purged=0");
    if !excluded.is_empty() {
        query
            .push(" AND a.id NOT IN (SELECT value FROM json_each(")
            .push_bind(serde_json::to_string(excluded)?)
            .push("))");
    }
    append_scope(query, filter)?;
    query.push(" ORDER BY chosen.added,chosen.ordinal");
    Ok(())
}

impl Catalog {
    pub async fn load_tabs(&self, scope: TabScope) -> Result<Option<Value>> {
        let state: Option<String> = sqlx::query_scalar("SELECT state FROM tab_state WHERE scope=?")
            .bind(scope.key())
            .fetch_optional(&self.db)
            .await?;
        Ok(state.as_deref().map(serde_json::from_str).transpose()?)
    }

    pub async fn save_tabs(
        &self,
        scope: TabScope,
        state: Value,
        retained_selection_keys: Option<Vec<String>>,
    ) -> Result<()> {
        let mut tx = self.db.begin().await?;
        sqlx::query("INSERT INTO tab_state(scope,state) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET state=excluded.state")
            .bind(scope.key())
            .bind(serde_json::to_string(&state)?)
            .execute(&mut *tx)
            .await?;
        if matches!(scope, TabScope::Reader) {
            self.persist_reader_references(&mut tx, &state).await?;
        }
        if let (TabScope::Explorer, Some(keys)) = (scope, retained_selection_keys) {
            sqlx::query("UPDATE tab_selection SET saved=0 WHERE saved=1")
                .execute(&mut *tx)
                .await?;
            let unique: HashSet<_> = keys.iter().collect();
            let retained = sqlx::query(
                "UPDATE tab_selection SET saved=1 WHERE key IN (SELECT value FROM json_each(?))",
            )
            .bind(serde_json::to_string(&keys)?)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            ensure!(
                retained as usize == unique.len(),
                "一覧タブの選択を保存できません"
            );
            // A drag, duplication, or a queued save may still use the previous
            // snapshot. Collect unreferenced snapshots on the next startup.
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn freeze_tab_selection(&self, selection: Selection) -> Result<Selection> {
        self.snapshot_tab_selection(selection, false).await
    }

    pub async fn snapshot_tab_selection(
        &self,
        selection: Selection,
        temporary: bool,
    ) -> Result<Selection> {
        if let Selection::Frozen {
            key,
            excluded,
            included,
            filter: None,
        } = &selection
        {
            if !temporary && excluded.is_empty() && included.is_empty() {
                return Ok(frozen(key.clone()));
            }
        }
        let key = if temporary {
            format!("temp-{}", uuid::Uuid::new_v4())
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        let _guard = self.mutation_gate.read().await;
        let simple_query = match &selection {
            Selection::Query {
                request,
                ranges: None,
                included,
                ..
            } if included.is_empty() => Some(request),
            _ => None,
        };
        let ids = if simple_query.is_none() && !matches!(&selection, Selection::Frozen { .. }) {
            Some(self.resolve_selection(&selection).await?)
        } else {
            None
        };
        let mut tx = self.db.begin().await?;
        sqlx::query("INSERT INTO tab_selection(key) VALUES(?)")
            .bind(&key)
            .execute(&mut *tx)
            .await?;
        if let (Some(request), Selection::Query { excluded, .. }) = (simple_query, &selection) {
            ensure!(excluded.len() <= 100_000, "選択の指定が多すぎます");
            let mut query = QueryBuilder::new(
                "INSERT INTO tab_selection_asset(selection_key,asset_id,ordinal) SELECT ",
            );
            query.push_bind(&key).push(",a.id,row_number() OVER (");
            order(&mut query, request);
            query.push(") FROM assets a WHERE ");
            predicate(&mut query, &request.filter, 0)?;
            if !excluded.is_empty() {
                query
                    .push(" AND a.id NOT IN (SELECT value FROM json_each(")
                    .push_bind(serde_json::to_string(excluded)?)
                    .push("))");
            }
            query.build().execute(&mut *tx).await?;
        } else if let Selection::Frozen {
            key: source,
            excluded,
            included,
            filter,
        } = &selection
        {
            let mut query = QueryBuilder::new(
                "INSERT INTO tab_selection_asset(selection_key,asset_id,ordinal) SELECT ",
            );
            query
                .push_bind(&key)
                .push(",id,row_number() OVER () FROM (");
            frozen_rows(&mut query, source, excluded, included, filter.as_ref())?;
            query.push(")");
            query.build().execute(&mut *tx).await?;
        } else if let Some(ids) = ids {
            sqlx::query(
                "INSERT INTO tab_selection_asset(selection_key,asset_id,ordinal)
                 SELECT ?,a.id,j.key FROM json_each(?) j JOIN assets a ON a.id=j.value",
            )
            .bind(&key)
            .bind(serde_json::to_string(&ids)?)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(frozen(key))
    }

    /// The caller owns this transient snapshot and releases it after the last
    /// operation has resolved it. Committed tab state keeps its snapshots.
    pub async fn discard_tab_selection(&self, key: &str) -> Result<()> {
        sqlx::query("DELETE FROM tab_selection WHERE key=? AND key LIKE 'temp-%' AND saved=0")
            .bind(key)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    pub(crate) async fn resolve_frozen_tab_selection(
        &self,
        key: &str,
        excluded: &[String],
        included: &[String],
        filter: Option<&Filter>,
    ) -> Result<Vec<String>> {
        let mut query = QueryBuilder::new("");
        frozen_rows(&mut query, key, excluded, included, filter)?;
        Ok(query.build_query_scalar().fetch_all(&self.db).await?)
    }

    pub(crate) async fn scoped_selection_ids(
        &self,
        ids: &[String],
        filter: &Filter,
    ) -> Result<Vec<String>> {
        let mut query = QueryBuilder::new("SELECT a.id FROM json_each(");
        query
            .push_bind(serde_json::to_string(ids)?)
            .push(") j JOIN assets a ON a.id=j.value WHERE a.purged=0");
        append_scope(&mut query, Some(filter))?;
        query.push(" GROUP BY a.id ORDER BY min(j.key)");
        Ok(query.build_query_scalar().fetch_all(&self.db).await?)
    }

    pub async fn tab_selection_members(
        &self,
        selection: Selection,
        ids: Vec<String>,
    ) -> Result<Vec<String>> {
        let Selection::Frozen {
            key,
            excluded,
            included,
            filter,
        } = selection
        else {
            anyhow::bail!("固定した一覧タブの選択を指定してください");
        };
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut query = QueryBuilder::new("SELECT a.id FROM json_each(");
        query
            .push_bind(serde_json::to_string(&ids)?)
            .push(
                ") j JOIN assets a ON a.id=j.value WHERE a.purged=0 AND
                    (EXISTS(SELECT 1 FROM tab_selection_asset s WHERE s.selection_key=",
            )
            .push_bind(key)
            .push(" AND s.asset_id=a.id) OR a.id IN (SELECT value FROM json_each(")
            .push_bind(serde_json::to_string(&included)?)
            .push(")))");
        append_scope(&mut query, filter.as_ref())?;
        let matches: Vec<String> = query.build_query_scalar().fetch_all(&self.db).await?;
        let matches: HashSet<_> = matches.into_iter().collect();
        let excluded: HashSet<_> = excluded.into_iter().collect();
        Ok(ids
            .into_iter()
            .filter(|id| matches.contains(id) && !excluded.contains(id))
            .collect())
    }

    pub async fn resolve_reader_selection(&self, selection: Selection) -> Result<Vec<Asset>> {
        let _guard = self.mutation_gate.read().await;
        let ids = self.resolve_selection(&selection).await?;
        let rows = sqlx::query(
            "SELECT a.* FROM json_each(?) j JOIN assets a ON a.id=j.value
             WHERE a.missing=0 AND a.deleted_ms IS NULL AND a.purged=0
             AND a.format NOT IN (SELECT format FROM hidden_formats)
             ORDER BY j.key",
        )
        .bind(serde_json::to_string(&ids)?)
        .fetch_all(&self.db)
        .await?;
        Ok(rows
            .iter()
            .map(asset_from_row)
            .filter(|asset| self.supports(Path::new(&asset.path)))
            .collect())
    }

    async fn reader_candidate_query(
        &self,
        columns: &str,
        selection: &Selection,
    ) -> Result<QueryBuilder<'static, Sqlite>> {
        let mut formats = self
            .plugin_formats()
            .handlers
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        formats.extend(
            crate::external::STANDARD_EXTENSIONS
                .iter()
                .map(|format| (*format).to_owned()),
        );
        formats.extend(
            crate::documents::SHEETS
                .iter()
                .map(|format| (*format).to_owned()),
        );
        let mut query = QueryBuilder::new(format!("SELECT {columns} FROM ("));
        if let Selection::Frozen {
            key,
            excluded,
            included,
            filter,
        } = selection
        {
            query.push("SELECT id,row_number() OVER () AS ordinal FROM (");
            frozen_rows(&mut query, key, excluded, included, filter.as_ref())?;
            query.push(")");
        } else {
            let ids = self.resolve_selection(selection).await?;
            query
                .push("SELECT value AS id,key AS ordinal FROM json_each(")
                .push_bind(serde_json::to_string(&ids)?)
                .push(")");
        }
        query
            .push(
                ") j JOIN assets a ON a.id=j.id WHERE a.missing=0 AND a.deleted_ms IS NULL
                   AND a.purged=0 AND a.format NOT IN (SELECT format FROM hidden_formats)
                   AND a.format IN (SELECT value FROM json_each(",
            )
            .push_bind(serde_json::to_string(&formats)?)
            .push("))");
        Ok(query)
    }

    pub async fn count_new_reader_selection(
        &self,
        selection: Selection,
        existing_ids: Vec<String>,
    ) -> Result<u32> {
        let _guard = self.mutation_gate.read().await;
        let mut query = self.reader_candidate_query("count(*)", &selection).await?;
        let mut ids = Vec::new();
        let mut references = Vec::new();
        for key in existing_ids {
            match serde_json::from_str::<(String, Option<String>)>(&key) {
                Ok(reference) => references.push(reference),
                Err(_) => ids.push(key),
            }
        }
        query
            .push(" AND a.id NOT IN (SELECT value FROM json_each(")
            .push_bind(serde_json::to_string(&ids)?)
            .push(")) AND NOT EXISTS(WITH RECURSIVE known(identity) AS (
                     SELECT json_extract(e.value,'$[1]') FROM json_each(")
            .push_bind(serde_json::to_string(&references)?)
            .push(") e WHERE json_extract(e.value,'$[0]')=a.id
                     UNION SELECT m.new_identity FROM verified_file_moves m
                     JOIN known k ON m.old_identity=k.identity WHERE m.asset_id=a.id
                   ) SELECT 1 FROM known WHERE identity IS a.identity)");
        Ok(query.build_query_scalar().fetch_one(&self.db).await?)
    }

    pub async fn resolve_reader_selection_page(
        &self,
        selection: Selection,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<ReaderCandidate>> {
        let _guard = self.mutation_gate.read().await;
        let mut query = self
            .reader_candidate_query("a.id,a.path,a.name,a.identity", &selection)
            .await?;
        query
            .push(" ORDER BY j.ordinal LIMIT ")
            .push_bind(limit.clamp(1, 512))
            .push(" OFFSET ")
            .push_bind(offset);
        let rows: Vec<(String, String, String, Option<String>)> =
            query.build_query_as().fetch_all(&self.db).await?;
        Ok(rows
            .into_iter()
            .map(|(id, path, name, identity)| ReaderCandidate {
                kind: crate::documents::kind_of(Path::new(&path)),
                id,
                path,
                name,
                identity,
            })
            .collect())
    }

    pub async fn tab_file_location(&self, id: &str) -> Result<Option<TabFileLocation>> {
        let path = self.validated_reader_path(id).await?;
        let Some(folder) = path.parent() else {
            return Ok(None);
        };
        if !self
            .active_source_paths()
            .await?
            .iter()
            .any(|root| folder.starts_with(root))
        {
            return Ok(None);
        }
        let id = if crate::external::is_external_id(id) {
            let registered: Option<String> = sqlx::query_scalar(
                "SELECT id FROM assets WHERE path=? AND missing=0 AND deleted_ms IS NULL AND purged=0",
            )
                .bind(path.to_string_lossy().as_ref())
                .fetch_optional(&self.db)
                .await?;
            match registered {
                Some(id) if self.validated_source(&id).await.is_ok() => Some(id),
                _ => None,
            }
        } else {
            Some(id.to_string())
        };
        Ok(Some(TabFileLocation {
            folder: folder.to_string_lossy().into_owned(),
            id,
        }))
    }

    pub async fn validated_reader_path(&self, id: &str) -> Result<std::path::PathBuf> {
        if crate::external::is_external_id(id) {
            self.validated_view_source(id).await
        } else {
            self.validated_registered_file(id, true).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::{Filter, SearchRequest, Sort};
    use serde_json::json;

    #[tokio::test]
    async fn restores_large_selection_with_exclusions_and_shared_snapshot() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(dir.path()).await?;
        sqlx::query(
            "WITH RECURSIVE files(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM files WHERE n<100000)
             INSERT INTO assets(id,path,name,format)
             SELECT printf('a%06d',n),printf('%d.png',n),printf('%06d',n),'png' FROM files",
        )
        .execute(&catalog.db)
        .await?;
        let request = SearchRequest::default();
        let frozen = catalog
            .freeze_tab_selection(Selection::Query {
                request,
                ranges: None,
                excluded: vec!["a000001".into(), "a000300".into()],
                included: vec![],
            })
            .await?;
        let Selection::Frozen { key, .. } = &frozen else {
            unreachable!()
        };
        let duplicate = catalog.freeze_tab_selection(frozen.clone()).await?;
        let retained =
            json!({ "tabs": [frozen, duplicate], "active": 1, "metadata": "a".repeat(70_000) });
        catalog
            .save_tabs(
                TabScope::Explorer,
                retained.clone(),
                Some(vec![key.clone(), key.clone()]),
            )
            .await?;
        let temporary = catalog.snapshot_tab_selection(frozen.clone(), true).await?;
        let Selection::Frozen {
            key: temporary_key, ..
        } = &temporary
        else {
            unreachable!()
        };
        assert_ne!(key, temporary_key);
        catalog.discard_tab_selection(temporary_key).await?;
        assert!(catalog.resolve_selection(&temporary).await?.is_empty());
        catalog.discard_tab_selection(key).await?;
        let failed = catalog
            .save_tabs(TabScope::Explorer, json!({}), Some(vec!["bad-key".into()]))
            .await;
        assert!(failed.is_err());
        catalog.db.close().await;
        let catalog = Catalog::open(dir.path()).await?;
        sqlx::raw_sql(
            "INSERT INTO assets(id,path,name,format) VALUES('new','new.png','000000','png');
             DELETE FROM assets WHERE id='a000002';
             UPDATE assets SET purged=1 WHERE id='a000004';",
        )
        .execute(&catalog.db)
        .await?;
        assert_eq!(catalog.load_tabs(TabScope::Explorer).await?, Some(retained));
        let ids = catalog.resolve_selection(&duplicate).await?;
        assert_eq!(ids.len(), 99_996);
        assert_eq!(catalog.selection_summary(&duplicate).await?.count, 99_996);
        assert_eq!(ids.first().map(String::as_str), Some("a000003"));
        assert_eq!(ids.last().map(String::as_str), Some("a100000"));
        assert_eq!(
            catalog
                .tab_selection_members(
                    duplicate,
                    ["new", "a000002", "a000004", "a000300", "a000301"]
                        .map(String::from)
                        .to_vec(),
                )
                .await?,
            ["a000301"]
        );
        assert!(serde_json::to_string(&frozen)?.len() < 1024);
        Ok(())
    }

    #[tokio::test]
    async fn finds_asset_beyond_first_page_with_same_random_order() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(dir.path()).await?;
        sqlx::query(
            "WITH RECURSIVE files(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM files WHERE n<750)
             INSERT INTO assets(id,path,name,format)
             SELECT printf('a%04d',n),printf('%d.png',n),'same name','png' FROM files",
        )
        .execute(&catalog.db)
        .await?;
        for sort in [Sort::Name, Sort::Random] {
            let request = SearchRequest {
                filter: Filter::Format {
                    value: "png".into(),
                },
                sort,
                descending: true,
                seed: 197,
                offset: 512,
            };
            let page = catalog.search(request.clone()).await?;
            assert_eq!(
                catalog
                    .tab_asset_index(request.clone(), &page.items[51].id)
                    .await?,
                Some(563)
            );
            assert_eq!(catalog.tab_asset_index(request, "missing").await?, None);
        }
        Ok(())
    }

    #[tokio::test]
    async fn reader_selection_keeps_the_explicit_order_across_media() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(dir.path()).await?;
        sqlx::raw_sql(
            "INSERT INTO assets(id,path,name,format,missing) VALUES
             ('image','a.png','same name','png',0),('sound','b.wav','sound','wav',0),
             ('video','c.mp4','video','mp4',0),('missing','d.png','same name','png',1),
             ('other','e.exe','other','exe',0);",
        )
        .execute(&catalog.db)
        .await?;
        let assets = catalog
            .resolve_reader_selection(Selection::Ids {
                ids: ["sound", "missing", "image", "other", "video", "sound"]
                    .map(String::from)
                    .to_vec(),
                filter: None,
            })
            .await?;
        assert_eq!(
            assets.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["sound", "image", "video"]
        );
        let selection = catalog
            .freeze_tab_selection(Selection::Ids {
                ids: ["sound", "missing", "image", "other", "video"]
                    .map(String::from)
                    .to_vec(),
                filter: None,
            })
            .await?;
        assert_eq!(
            catalog
                .count_new_reader_selection(selection.clone(), vec!["sound".into()])
                .await?,
            2
        );
        assert_eq!(
            catalog
                .count_new_reader_selection(
                    selection.clone(),
                    vec![r#"["sound","older-file-id"]"#.into()]
                )
                .await?,
            3
        );
        let page = catalog
            .resolve_reader_selection_page(selection, 1, 2)
            .await?;
        assert_eq!(
            page.iter()
                .map(|asset| asset.id.as_str())
                .collect::<Vec<_>>(),
            ["image", "video"]
        );
        Ok(())
    }

    #[tokio::test]
    async fn scoped_selection_and_drag_snapshot_have_distinct_lifetimes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(dir.path()).await?;
        sqlx::raw_sql(
            "INSERT INTO assets(id,path,name,format,tags) VALUES
             ('a','a.png','a','png','source'),('b','b.png','b','png','source'),
             ('c','c.png','c','png','source'),('d','d.png','d','png','elsewhere');",
        )
        .execute(&catalog.db)
        .await?;
        let filter = Filter::Tag {
            value: "source".into(),
        };
        let explicit = Selection::Ids {
            ids: vec!["b".into(), "a".into(), "a".into(), "d".into()],
            filter: Some(filter.clone()),
        };
        let Selection::Frozen { key, .. } = catalog.freeze_tab_selection(explicit.clone()).await?
        else {
            unreachable!()
        };
        let scoped = Selection::Frozen {
            key,
            excluded: vec![],
            included: vec!["d".into()],
            filter: Some(filter),
        };
        let drag = catalog.freeze_tab_selection(scoped.clone()).await?;
        assert_eq!(catalog.resolve_selection(&drag).await?, ["b", "a"]);
        sqlx::raw_sql(
            "UPDATE assets SET tags='elsewhere' WHERE id='b';
             UPDATE assets SET deleted_ms=42 WHERE id='a';
             INSERT INTO assets(id,path,name,format,tags) VALUES ('new','new.png','new','png','source');",
        ).execute(&catalog.db).await?;
        assert!(catalog.resolve_selection(&explicit).await?.is_empty());
        assert_eq!(catalog.selection_summary(&scoped).await?.count, 0);
        assert!(catalog
            .tab_selection_members(
                scoped.clone(),
                vec!["a".into(), "b".into(), "d".into(), "new".into()]
            )
            .await?
            .is_empty());
        assert!(catalog
            .set_selection_tag(&scoped, "modified", true)
            .await?
            .is_empty());
        assert_eq!(catalog.resolve_selection(&drag).await?, ["b", "a"]);
        Ok(())
    }

    #[tokio::test]
    async fn restores_external_reader_only_for_the_original_file() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let library = dir.path().join("catalog");
        let source = dir.path().join("source");
        std::fs::create_dir(&source)?;
        let path = source.join("example.txt");
        std::fs::write(&path, "first")?;
        let catalog = Catalog::open(&library).await?;
        catalog.register_source(&source).await?;

        let asset = catalog.open_dropped_reader_file(&path, "tab").await?;
        assert_eq!(
            catalog
                .count_new_dropped_reader_files(
                    vec![path.to_string_lossy().into_owned()],
                    vec![asset.id.clone()]
                )
                .await?,
            0
        );
        assert!(crate::external::is_external_id(&asset.id));
        assert_eq!(
            catalog.open_dropped_reader_file(&path, "audio").await?.id,
            asset.id
        );
        assert_eq!(
            catalog.tab_file_location(&asset.id).await?.unwrap().id,
            None
        );
        assert!(catalog
            .write_text(&asset.id, "edited".into(), None)
            .await
            .is_err());
        for table in ["assets", "external_recent"] {
            let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
                .fetch_one(&catalog.db)
                .await?;
            assert_eq!(count, 0);
        }
        catalog.release_external_view(&asset.id, "tab");
        assert_eq!(
            catalog.validated_view_source(&asset.id).await?,
            path.canonicalize()?
        );

        assert_eq!(
            sqlx::query_scalar::<_, u32>("SELECT count(*) FROM reader_external")
                .fetch_one(&catalog.db)
                .await?,
            0
        );
        catalog
            .save_tabs(
                TabScope::Reader,
                json!({"tabs": [{"fileId": asset.id}]}),
                None,
            )
            .await?;
        catalog.db.close().await;
        let catalog = Catalog::open(&library).await?;
        let restored = catalog.restore_reader_file(&asset.id, "tab", None).await?;
        assert_eq!(restored.id, asset.id);
        assert_eq!(std::fs::read_to_string(&path)?, "first");
        catalog
            .save_tabs(TabScope::Reader, json!({"tabs": []}), None)
            .await?;
        assert_eq!(
            sqlx::query_scalar::<_, u32>("SELECT count(*) FROM reader_external")
                .fetch_one(&catalog.db)
                .await?,
            0
        );
        assert!(catalog.validated_view_source(&asset.id).await.is_ok());
        std::fs::rename(&path, source.join("original.txt"))?;
        assert!(catalog
            .restore_reader_file(&asset.id, "tab", None)
            .await
            .is_err());
        #[cfg(windows)]
        {
            std::fs::write(&path, "first")?;
            assert!(catalog
                .restore_reader_file(&asset.id, "tab", None)
                .await
                .is_err());
        }
        std::fs::write(&path, "other")?;
        assert!(catalog
            .restore_reader_file(&asset.id, "tab", None)
            .await
            .is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn registered_reader_rejects_replaced_identity_even_after_catalog_path_reuse(
    ) -> Result<()> {
        let dir = tempfile::tempdir()?;
        let library = Catalog::open(&dir.path().join("catalog")).await?;
        let source = dir.path().join("source");
        std::fs::create_dir(&source)?;
        library.register_source(&source).await?;
        let path = source.join("example.txt");
        std::fs::write(&path, "same content")?;
        library.index(path.canonicalize()?, false).await?;
        let id: String = sqlx::query_scalar("SELECT id FROM assets")
            .fetch_one(&library.db)
            .await?;
        let identity = library.reader_file_identity(&id).await?.unwrap();
        let moved = source.join("renamed.txt");
        std::fs::rename(&path, &moved)?;
        sqlx::query("UPDATE assets SET path=? WHERE id=?")
            .bind(moved.canonicalize()?.to_string_lossy().as_ref())
            .bind(&id)
            .execute(&library.db)
            .await?;
        assert!(library
            .restore_reader_file(&id, "tab", Some(&identity))
            .await
            .is_ok());
        std::fs::write(&path, "same content")?;
        sqlx::query("UPDATE assets SET path=?,identity=? WHERE id=?")
            .bind(path.canonicalize()?.to_string_lossy().as_ref())
            .bind(crate::storage::identity(&path))
            .bind(&id)
            .execute(&library.db)
            .await?;
        assert!(library
            .restore_reader_file(&id, "tab", Some(&identity))
            .await
            .is_err());
        Ok(())
    }

    #[tokio::test]
    async fn registered_plugin_format_can_restore_and_reveal_while_enabled() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(&dir.path().join("catalog")).await?;
        let source = dir.path().join("source");
        std::fs::create_dir(&source)?;
        catalog.register_source(&source).await?;
        let path = source.join("file.demo");
        std::fs::write(&path, "demo")?;
        catalog.plugin_formats.write().unwrap().handlers.insert(
            "demo".into(),
            crate::plugins::FormatHandler {
                plugin: "demo".into(),
                dir: source,
                kind: crate::MediaKind::Image,
                thumbnail: None,
                viewer: Some("view.html".into()),
                native: false,
            },
        );
        sqlx::query(
            "INSERT INTO assets(id,path,name,format,identity) VALUES('demo',?,'demo','demo',?)",
        )
        .bind(path.canonicalize()?.to_string_lossy().as_ref())
        .bind(crate::storage::identity(&path))
        .execute(&catalog.db)
        .await?;
        let identity = catalog.reader_file_identity("demo").await?;
        assert!(catalog
            .restore_reader_file("demo", "tab", identity.as_deref())
            .await
            .is_ok());
        assert_eq!(
            catalog
                .tab_file_location("demo")
                .await?
                .unwrap()
                .id
                .as_deref(),
            Some("demo")
        );
        assert!(catalog
            .open_dropped_reader_file(&path, "drop")
            .await
            .is_err());
        catalog
            .plugin_formats
            .write()
            .unwrap()
            .hidden
            .insert("demo".into());
        assert!(catalog
            .restore_reader_file("demo", "tab", identity.as_deref())
            .await
            .is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn csv_session_saves_to_moved_original_and_refuses_another_file_even_with_force(
    ) -> Result<()> {
        let dir = tempfile::tempdir()?;
        let catalog = Catalog::open(&dir.path().join("catalog")).await?;
        let source = dir.path().join("source");
        std::fs::create_dir(&source)?;
        catalog.plugin_formats.write().unwrap().hidden.remove("csv");
        catalog.register_source(&source).await?;
        let path = source.join("original.csv");
        let moved = source.join("moved.csv");
        std::fs::write(&path, "original\n")?;
        catalog.index(path.canonicalize()?, false).await?;
        let id: String = sqlx::query_scalar("SELECT id FROM assets")
            .fetch_one(&catalog.db)
            .await?;
        let session = catalog.sheet_open(&id).await?.session;
        catalog
            .sheet_set(
                &session,
                0,
                vec![crate::sheets::CellEdit {
                    row: 1,
                    column: 1,
                    input: "edited".into(),
                }],
            )
            .await?;
        std::fs::rename(&path, &moved)?;
        std::fs::write(&path, "replacement\n")?;
        sqlx::query("UPDATE assets SET path=? WHERE id=?")
            .bind(moved.canonicalize()?.to_string_lossy().as_ref())
            .bind(&id)
            .execute(&catalog.db)
            .await?;
        catalog.sheet_save(&session, false).await?;
        assert!(std::fs::read_to_string(&moved)?.contains("edited"));
        sqlx::query("UPDATE assets SET path=?,identity=? WHERE id=?")
            .bind(path.canonicalize()?.to_string_lossy().as_ref())
            .bind(crate::storage::identity(&path))
            .bind(&id)
            .execute(&catalog.db)
            .await?;
        assert!(catalog.sheet_save(&session, true).await.is_err());
        assert_eq!(std::fs::read_to_string(&path)?, "replacement\n");
        Ok(())
    }

    #[tokio::test]
    async fn fifth_workbook_keeps_the_older_sessions_and_window_close_releases_capacity(
    ) -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("source");
        std::fs::create_dir(&source)?;
        let path = source.join("example.csv");
        std::fs::write(&path, "first,second\n")?;
        let catalog = Catalog::open(&dir.path().join("catalog")).await?;
        catalog.plugin_formats.write().unwrap().hidden.remove("csv");
        catalog.register_source(&source).await?;
        catalog.index(path.canonicalize()?, false).await?;
        let id: String = sqlx::query_scalar("SELECT id FROM assets")
            .fetch_one(&catalog.db)
            .await?;
        let location = catalog.tab_file_location(&id).await?.unwrap();
        assert_eq!(Path::new(&location.folder), source.canonicalize()?);
        assert_eq!(location.id.as_deref(), Some(id.as_str()));
        let mut sessions = Vec::new();
        for number in 0..4 {
            sessions.push(
                catalog
                    .sheet_open_for_window(&id, Some(format!("window-{number}")))
                    .await?
                    .session,
            );
        }
        let mut disabled = catalog.plugin_formats().clone();
        disabled.hidden.insert("csv".into());
        assert!(catalog
            .apply_plugin_formats(disabled.clone())
            .await
            .is_err());
        assert!(catalog.sheets_enabled());
        catalog
            .sheet_set(
                &sessions[0],
                0,
                vec![crate::sheets::CellEdit {
                    row: 1,
                    column: 1,
                    input: "unsaved edit".into(),
                }],
            )
            .await?;
        let fifth = catalog.sheet_open(&id).await;
        assert_eq!(
            crate::error::AppError::from(fifth.err().expect("fifth session refused")).code,
            crate::error::ErrorCode::ResourceLimit
        );
        let range = || crate::sheets::CellRange {
            sheet: 0,
            top: 1,
            left: 1,
            bottom: 1,
            right: 1,
        };
        assert_eq!(
            catalog.sheet_cells(&sessions[0], range()).await?[0].text,
            "unsaved edit"
        );
        catalog.sheet_close_window("window-0");
        assert!(catalog.sheet_cells(&sessions[0], range()).await.is_err());
        assert!(catalog.sheet_open(&id).await.is_ok());
        catalog.sheet_close_window("window-1");
        catalog.sheet_close_window("window-2");
        catalog.sheet_close_window("window-3");
        Ok(())
    }
}
