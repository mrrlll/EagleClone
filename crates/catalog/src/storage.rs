use anyhow::{ensure, Result};
use sqlx::{Row, SqlitePool};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

static BACKUP_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn valid_backup(path: &Path) -> bool {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .read_only(true);
    let Ok(pool) = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
    else {
        return false;
    };
    let check = sqlx::query_scalar::<_, String>("PRAGMA quick_check")
        .fetch_all(&pool)
        .await;
    let has_assets = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='assets')",
    )
    .fetch_one(&pool)
    .await
    .unwrap_or(false);
    pool.close().await;
    has_assets && check.is_ok_and(|rows| rows == ["ok"])
}

pub async fn backup(db: &SqlitePool, dir: &Path, force: bool) -> Result<()> {
    // A daily backup and a pre-change backup may be requested concurrently.
    let _guard = BACKUP_GATE.lock().await;
    let folder = dir.join("backups");
    tokio::fs::create_dir_all(&folder).await?;
    let day = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() / 86400;
    let target = folder.join(format!(
        "{day:08}-{}.complete.sqlite",
        if force {
            uuid::Uuid::new_v4().to_string()
        } else {
            "daily".into()
        }
    ));
    if target.exists() {
        // This name is published only after successful validation and flush.
        // Legacy .sqlite names cannot suppress a completed snapshot.
        return Ok(());
    }
    let partial = folder.join(format!("{}.partial", uuid::Uuid::new_v4()));
    let result = async {
        sqlx::query("VACUUM INTO ?")
            .bind(partial.to_string_lossy().as_ref())
            .execute(db)
            .await?;
        ensure!(
            valid_backup(&partial).await,
            "バックアップの整合性確認に失敗しました"
        );
        tokio::fs::OpenOptions::new()
            .write(true)
            .open(&partial)
            .await?
            .sync_all()
            .await?;
        // Same-directory rename publishes only a complete, validated snapshot.
        tokio::fs::rename(&partial, &target).await?;
        Ok::<_, anyhow::Error>(())
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&partial).await;
    }
    result?;
    let mut entries = tokio::fs::read_dir(&folder).await?;
    let mut backups = vec![];
    while let Some(entry) = entries.next_entry().await? {
        if entry.path().extension().is_some_and(|s| s == "sqlite") {
            backups.push((entry.metadata().await?.modified()?, entry.path()));
        }
    }
    backups.sort_by_key(|(time, _)| *time);
    let remove = backups.len().saturating_sub(7);
    for (_, path) in backups.into_iter().take(remove) {
        tokio::fs::remove_file(path).await?;
    }
    Ok(())
}

pub async fn upgrade(db: &SqlitePool, dir: &Path) -> Result<()> {
    let columns = sqlx::query("PRAGMA table_info(assets)")
        .fetch_all(db)
        .await?;
    if !columns
        .iter()
        .any(|r| r.get::<String, _>("name") == "identity")
    {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("ALTER TABLE assets ADD COLUMN identity TEXT; ALTER TABLE assets ADD COLUMN modified TEXT NOT NULL DEFAULT ''; CREATE INDEX asset_identity ON assets(identity); PRAGMA user_version=1;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 2 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql(r#"
            ALTER TABLE assets ADD COLUMN format TEXT NOT NULL DEFAULT '';
            ALTER TABLE assets ADD COLUMN modified_ms REAL NOT NULL DEFAULT 0;
            ALTER TABLE assets ADD COLUMN indexed_ms REAL NOT NULL DEFAULT 0;
            CREATE TABLE collections(id TEXT PRIMARY KEY,name TEXT NOT NULL,parent_id TEXT REFERENCES collections(id),filter TEXT);
            CREATE TABLE collection_assets(collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,PRIMARY KEY(collection_id,asset_id));
            CREATE INDEX collection_asset_id ON collection_assets(asset_id);
            CREATE TABLE asset_colors(asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,l REAL NOT NULL,a REAL NOT NULL,b REAL NOT NULL);
            CREATE INDEX asset_colors_id ON asset_colors(asset_id);
            CREATE INDEX asset_rating ON assets(rating,id);
            CREATE INDEX asset_size ON assets(size,id);
            CREATE INDEX asset_modified ON assets(modified_ms,id);
            CREATE INDEX asset_indexed ON assets(indexed_ms,id);
            CREATE VIRTUAL TABLE asset_search USING fts5(search,content='assets',content_rowid='rowid',tokenize='trigram');
            CREATE TRIGGER asset_search_insert AFTER INSERT ON assets BEGIN INSERT INTO asset_search(rowid,search) VALUES(new.rowid,new.search); END;
            CREATE TRIGGER asset_search_delete AFTER DELETE ON assets BEGIN INSERT INTO asset_search(asset_search,rowid,search) VALUES('delete',old.rowid,old.search); END;
            CREATE TRIGGER asset_search_update AFTER UPDATE OF search ON assets BEGIN INSERT INTO asset_search(asset_search,rowid,search) VALUES('delete',old.rowid,old.search); INSERT INTO asset_search(rowid,search) VALUES(new.rowid,new.search); END;
            INSERT INTO asset_search(asset_search) VALUES('rebuild');
            PRAGMA user_version=2;
        "#).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 3 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE operations(id TEXT PRIMARY KEY,kind TEXT NOT NULL,state TEXT NOT NULL,created_ms REAL NOT NULL); CREATE TABLE operation_items(operation_id TEXT NOT NULL REFERENCES operations(id),ordinal INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(operation_id,ordinal)); PRAGMA user_version=3;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 4 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE cache_files(path TEXT PRIMARY KEY,asset_id TEXT NOT NULL,kind TEXT NOT NULL,last_used REAL NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0); CREATE INDEX cache_asset ON cache_files(asset_id); CREATE INDEX cache_last_used ON cache_files(last_used); INSERT INTO cache_files(path,asset_id,kind) SELECT thumbnail,id,'thumbnail' FROM assets WHERE thumbnail IS NOT NULL; PRAGMA user_version=4;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 5 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE INDEX asset_name_nocase ON assets(name COLLATE NOCASE,id); CREATE INDEX asset_width ON assets(width,id); CREATE INDEX asset_height ON assets(height,id); CREATE INDEX asset_aspect ON assets((1.0*width/NULLIF(height,0)),id); CREATE INDEX asset_color_lab ON asset_colors(l,a,b,asset_id); PRAGMA user_version=5;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 6 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE INDEX asset_numeric ON assets(width,height,rating,size,modified_ms,indexed_ms,id); PRAGMA user_version=6;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 7 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE INDEX asset_color_asset_lab ON asset_colors(asset_id,l,a,b); PRAGMA user_version=7;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 8 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE external_locations(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,old_path TEXT NOT NULL,identity TEXT NOT NULL,created_ms REAL NOT NULL,retired INTEGER NOT NULL DEFAULT 0); CREATE INDEX external_locations_path ON external_locations(old_path,retired); CREATE TABLE link_reviews(id TEXT PRIMARY KEY,history_id TEXT NOT NULL REFERENCES external_locations(id) ON DELETE CASCADE,new_asset_id TEXT NOT NULL,created_ms REAL NOT NULL,state TEXT NOT NULL DEFAULT 'pending',choice TEXT,UNIQUE(history_id,new_asset_id)); CREATE INDEX link_reviews_state ON link_reviews(state,created_ms); PRAGMA user_version=8;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 9 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("ALTER TABLE sources ADD COLUMN identity TEXT; PRAGMA user_version=9;")
            .execute(&mut *tx)
            .await?;
        // Legacy roots have no recorded identity. Only backfill an existing,
        // plain directory during this migration; a missing root stays unknown.
        let paths: Vec<String> = sqlx::query_scalar("SELECT path FROM sources")
            .fetch_all(&mut *tx)
            .await?;
        for path in paths {
            if crate::sources::plain_directory(Path::new(&path)) {
                sqlx::query("UPDATE sources SET identity=? WHERE path=?")
                    .bind(identity(Path::new(&path)))
                    .bind(&path)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 10 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql(r#"
            CREATE TABLE IF NOT EXISTS watch_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
            INSERT OR IGNORE INTO watch_revision VALUES(1,0);
            CREATE TRIGGER IF NOT EXISTS watch_assets_insert AFTER INSERT ON assets BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_assets_delete AFTER DELETE ON assets BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_assets_update AFTER UPDATE OF path ON assets WHEN old.path IS NOT new.path BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_sources_insert AFTER INSERT ON sources BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_sources_delete AFTER DELETE ON sources BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_sources_update AFTER UPDATE OF path,identity ON sources WHEN old.path IS NOT new.path OR old.identity IS NOT new.identity BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_history_insert AFTER INSERT ON external_locations BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_history_delete AFTER DELETE ON external_locations BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            CREATE TRIGGER IF NOT EXISTS watch_history_update AFTER UPDATE OF old_path,retired ON external_locations WHEN old.old_path IS NOT new.old_path OR old.retired IS NOT new.retired BEGIN UPDATE watch_revision SET revision=revision+1 WHERE id=1; END;
            PRAGMA user_version=10;
        "#).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 11 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS display_preferences(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL); PRAGMA user_version=11;")
            .execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 12 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS annotations(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,name TEXT NOT NULL,revision INTEGER NOT NULL,source_token TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,shapes TEXT NOT NULL,updated_ms REAL NOT NULL); CREATE INDEX IF NOT EXISTS annotations_asset ON annotations(asset_id,updated_ms); PRAGMA user_version=12;")
            .execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 13 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        let columns = sqlx::query("PRAGMA table_info(assets)")
            .fetch_all(&mut *tx)
            .await?;
        if !columns
            .iter()
            .any(|r| r.get::<String, _>("name") == "duration_ms")
        {
            sqlx::query("ALTER TABLE assets ADD COLUMN duration_ms REAL")
                .execute(&mut *tx)
                .await?;
        }
        if !columns
            .iter()
            .any(|r| r.get::<String, _>("name") == "video_codec")
        {
            sqlx::query("ALTER TABLE assets ADD COLUMN video_codec TEXT")
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("PRAGMA user_version=13")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 14 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS collector_imports(id TEXT PRIMARY KEY,payload TEXT NOT NULL,retry_payload TEXT,received_ms REAL NOT NULL,asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,error TEXT); CREATE INDEX IF NOT EXISTS collector_asset ON collector_imports(asset_id,received_ms DESC,id); CREATE INDEX IF NOT EXISTS collector_received ON collector_imports(received_ms DESC,id); PRAGMA user_version=14;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 15 {
        // In-app trash. A trashed row keeps its metadata until the trash is
        // emptied; an emptied row stays as a hidden placeholder ("purged") so a
        // rescan of its folder does not register the original again.
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        // Safe to re-run: a database may report an older version than its columns.
        let columns: Vec<String> = sqlx::query("PRAGMA table_info(assets)")
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .map(|r| r.get("name"))
            .collect();
        if !columns.iter().any(|c| c == "deleted_ms") {
            sqlx::query("ALTER TABLE assets ADD COLUMN deleted_ms REAL")
                .execute(&mut *tx)
                .await?;
        }
        if !columns.iter().any(|c| c == "purged") {
            sqlx::query("ALTER TABLE assets ADD COLUMN purged INTEGER NOT NULL DEFAULT 0")
                .execute(&mut *tx)
                .await?;
        }
        sqlx::raw_sql("CREATE INDEX IF NOT EXISTS asset_deleted ON assets(deleted_ms) WHERE deleted_ms IS NOT NULL; PRAGMA user_version=15;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 16 {
        // "最近使用" (last opened) and tag groups. Group members are tag names,
        // since tags themselves are stored as text on each file.
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        let used = sqlx::query("PRAGMA table_info(assets)")
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .any(|r| r.get::<String, _>("name") == "used_ms");
        if !used {
            sqlx::query("ALTER TABLE assets ADD COLUMN used_ms REAL")
                .execute(&mut *tx)
                .await?;
        }
        sqlx::raw_sql("CREATE INDEX IF NOT EXISTS asset_used ON assets(used_ms) WHERE used_ms IS NOT NULL; CREATE TABLE IF NOT EXISTS tag_groups(id TEXT PRIMARY KEY,name TEXT NOT NULL,color TEXT,position INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS tag_group_members(group_id TEXT NOT NULL REFERENCES tag_groups(id) ON DELETE CASCADE,tag TEXT NOT NULL,PRIMARY KEY(group_id,tag)); CREATE INDEX IF NOT EXISTS tag_group_member_tag ON tag_group_members(tag); PRAGMA user_version=16;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 17 {
        // Tag group descriptions and favourite tags ("よく使うタグ").
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        let described = sqlx::query("PRAGMA table_info(tag_groups)")
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .any(|r| r.get::<String, _>("name") == "description");
        if !described {
            sqlx::query("ALTER TABLE tag_groups ADD COLUMN description TEXT NOT NULL DEFAULT ''")
                .execute(&mut *tx)
                .await?;
        }
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS tag_favorites(tag TEXT PRIMARY KEY); PRAGMA user_version=17;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 18 {
        // Formats of plugins that are turned off. Their files stay registered
        // but are left out of every search; the sheet plugin starts off.
        let mut tx = db.begin().await?;
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS hidden_formats(format TEXT PRIMARY KEY); INSERT OR IGNORE INTO hidden_formats VALUES('csv'),('tsv'),('xlsx'),('xlsm'); CREATE INDEX IF NOT EXISTS asset_format ON assets(format); PRAGMA user_version=18;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    if version < 19 {
        // Small pieces of UI state kept with the library, such as where the
        // app was last time, so it reopens there.
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS ui_state(key TEXT PRIMARY KEY,value TEXT NOT NULL); PRAGMA user_version=19;")
            .execute(db)
            .await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 20 {
        // 「インポート」: files added without a folder wait here until they are
        // put in one. Browser captures also note where the app moved them, so
        // an interrupted move can be finished after a restart.
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        let has = |rows: &[sqlx::sqlite::SqliteRow], name: &str| {
            rows.iter().any(|r| r.get::<String, _>("name") == name)
        };
        let assets = sqlx::query("PRAGMA table_info(assets)")
            .fetch_all(&mut *tx)
            .await?;
        if !has(&assets, "inbox_ms") {
            sqlx::query("ALTER TABLE assets ADD COLUMN inbox_ms REAL")
                .execute(&mut *tx)
                .await?;
        }
        let imports = sqlx::query("PRAGMA table_info(collector_imports)")
            .fetch_all(&mut *tx)
            .await?;
        if !has(&imports, "destination") {
            sqlx::query("ALTER TABLE collector_imports ADD COLUMN destination TEXT")
                .execute(&mut *tx)
                .await?;
        }
        sqlx::raw_sql("CREATE INDEX IF NOT EXISTS asset_inbox ON assets(inbox_ms) WHERE inbox_ms IS NOT NULL; UPDATE assets SET inbox_ms=(SELECT max(c.received_ms) FROM collector_imports c WHERE c.asset_id=assets.id) WHERE inbox_ms IS NULL AND id IN (SELECT asset_id FROM collector_imports WHERE asset_id IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM collection_assets ca WHERE ca.asset_id=assets.id); PRAGMA user_version=20;").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 21 {
        backup(db, dir, true).await?;
        let mut tx = db.begin().await?;
        let has_search: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('annotations') WHERE name='search')",
        )
        .fetch_one(&mut *tx)
        .await?;
        if !has_search {
            sqlx::query("ALTER TABLE annotations ADD COLUMN search TEXT NOT NULL DEFAULT ''")
                .execute(&mut *tx)
                .await?;
        }
        crate::annotations::backfill_search(&mut tx).await?;
        sqlx::raw_sql(
            "CREATE VIRTUAL TABLE IF NOT EXISTS annotation_search USING fts5(search,content='annotations',content_rowid='rowid',tokenize='trigram');
            INSERT INTO annotation_search(annotation_search) VALUES('rebuild');
            CREATE TRIGGER IF NOT EXISTS annotations_search_insert AFTER INSERT ON annotations BEGIN
                INSERT INTO annotation_search(rowid,search) VALUES(new.rowid,new.search);
            END;
            CREATE TRIGGER IF NOT EXISTS annotations_search_update AFTER UPDATE OF search ON annotations WHEN new.search <> old.search BEGIN
                INSERT INTO annotation_search(annotation_search,rowid,search) VALUES('delete',old.rowid,old.search);
                INSERT INTO annotation_search(rowid,search) VALUES(new.rowid,new.search);
            END;
            CREATE TRIGGER IF NOT EXISTS annotations_search_delete AFTER DELETE ON annotations BEGIN
                INSERT INTO annotation_search(annotation_search,rowid,search) VALUES('delete',old.rowid,old.search);
            END;
            PRAGMA user_version=21;",
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(db).await?;
    if version < 22 {
        let mut tx = db.begin().await?;
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS asset_search_stats(
                format TEXT PRIMARY KEY, total INTEGER NOT NULL, trashed INTEGER NOT NULL);
             DELETE FROM asset_search_stats;
             INSERT INTO asset_search_stats
                SELECT format,count(*),sum(deleted_ms IS NOT NULL) FROM assets GROUP BY format;
             CREATE TRIGGER IF NOT EXISTS asset_stats_insert AFTER INSERT ON assets BEGIN
                INSERT INTO asset_search_stats VALUES(new.format,1,new.deleted_ms IS NOT NULL)
                    ON CONFLICT(format) DO UPDATE SET total=total+1,trashed=trashed+excluded.trashed;
             END;
             CREATE TRIGGER IF NOT EXISTS asset_stats_delete AFTER DELETE ON assets BEGIN
                UPDATE asset_search_stats SET total=total-1,trashed=trashed-(old.deleted_ms IS NOT NULL)
                    WHERE format=old.format;
             END;
             CREATE TRIGGER IF NOT EXISTS asset_stats_update AFTER UPDATE OF format,deleted_ms ON assets
             WHEN old.format IS NOT new.format OR (old.deleted_ms IS NULL) != (new.deleted_ms IS NULL) BEGIN
                UPDATE asset_search_stats SET total=total-1,trashed=trashed-(old.deleted_ms IS NOT NULL)
                    WHERE format=old.format;
                INSERT INTO asset_search_stats VALUES(new.format,1,new.deleted_ms IS NOT NULL)
                    ON CONFLICT(format) DO UPDATE SET total=total+1,trashed=trashed+excluded.trashed;
             END;
             PRAGMA user_version=22;",
        ).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(db).await?;
    if version < 23 {
        // Sounds without artwork now show their waveform: forget the audio
        // thumbnails so the list draws them again (the old files leave with
        // the next cache upkeep). Sources and metadata stay as they are.
        let formats = crate::audio::EXTENSIONS
            .iter()
            .map(|e| format!("'{e}'"))
            .collect::<Vec<_>>()
            .join(",");
        let mut tx = db.begin().await?;
        sqlx::raw_sql(&format!(
            "DELETE FROM cache_files WHERE kind='thumbnail' AND path IN
                (SELECT thumbnail FROM assets WHERE format IN ({formats}) AND thumbnail IS NOT NULL);
             UPDATE assets SET thumbnail=NULL WHERE format IN ({formats});
             PRAGMA user_version=23;"
        ))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db)
        .await?;
    if version < 24 {
        let mut tx = db.begin().await?;
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS pdf_bookmarks(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                page INTEGER NOT NULL CHECK(page > 0),
                name TEXT NOT NULL,
                anchors TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS pdf_bookmarks_asset ON pdf_bookmarks(asset_id,page,id);
             CREATE TRIGGER IF NOT EXISTS pdf_bookmarks_purge AFTER UPDATE OF purged ON assets
             WHEN new.purged=1 AND old.purged=0 BEGIN
                DELETE FROM pdf_bookmarks WHERE asset_id=new.id;
             END;
             PRAGMA user_version=24;",
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    if version < 25 {
        let mut tx = db.begin().await?;
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS pdf_readings(
                asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                version TEXT NOT NULL,
                revision INTEGER NOT NULL,
                entries TEXT NOT NULL,
                PRIMARY KEY(asset_id,version)
             );
             CREATE TRIGGER IF NOT EXISTS pdf_readings_purge AFTER UPDATE OF purged ON assets
             WHEN new.purged=1 AND old.purged=0 BEGIN
                DELETE FROM pdf_readings WHERE asset_id=new.id;
             END;
             PRAGMA user_version=25;",
        ).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    if version < 26 {
        let mut tx = db.begin().await?;
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS tab_state(scope TEXT PRIMARY KEY, state TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS tab_selection(key TEXT PRIMARY KEY, saved INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE IF NOT EXISTS tab_selection_asset(
                selection_key TEXT NOT NULL REFERENCES tab_selection(key) ON DELETE CASCADE,
                asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                ordinal INTEGER NOT NULL,
                PRIMARY KEY(selection_key, asset_id)
             ) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS tab_selection_order ON tab_selection_asset(selection_key, ordinal);
             CREATE INDEX IF NOT EXISTS tab_selection_asset_id ON tab_selection_asset(asset_id);
             CREATE TABLE IF NOT EXISTS reader_external(
                id TEXT PRIMARY KEY, path TEXT NOT NULL COLLATE NOCASE,
                identity TEXT NOT NULL, digest TEXT NOT NULL,
                UNIQUE(path, identity, digest)
             );
             PRAGMA user_version=26;",
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    if version < 27 {
        let mut tx = db.begin().await?;
        let has_version: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('reader_external') WHERE name='file_version')",
        ).fetch_one(&mut *tx).await?;
        if !has_version {
            sqlx::query("ALTER TABLE reader_external ADD COLUMN file_version TEXT")
                .execute(&mut *tx).await?;
        }
        sqlx::query("PRAGMA user_version=27").execute(&mut *tx).await?;
        tx.commit().await?;
    }
    if version < 28 {
        let mut tx = db.begin().await?;
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS verified_file_moves(
                asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
                old_identity TEXT NOT NULL,
                new_identity TEXT NOT NULL,
                PRIMARY KEY(asset_id,old_identity,new_identity)
             ) WITHOUT ROWID;
             PRAGMA user_version=28;",
        ).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    Ok(())
}

#[cfg(windows)]
pub fn identity(path: &Path) -> Option<String> {
    identity_file(&metadata_handle(path)?)
}

#[cfg(windows)]
fn metadata_handle(path: &Path) -> Option<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    std::fs::OpenOptions::new()
        .access_mode(0)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()
}

pub(crate) fn is_recycle_path(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::Component;
        // A volume's system recycle directory is an immediate child of its
        // root. Do not exclude ordinary nested folders with the same name.
        let mut components = path.components();
        if !matches!(components.next(), Some(Component::Prefix(_)))
            || !matches!(components.next(), Some(Component::RootDir))
        {
            return false;
        }
        matches!(components.next(), Some(Component::Normal(name)) if name.to_string_lossy().eq_ignore_ascii_case("$Recycle.Bin"))
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

pub(crate) fn is_paste_staging(path: &Path) -> bool {
    path.components().any(|part| {
        let name = part.as_os_str().to_string_lossy();
        name.starts_with(".eagleclone-paste-") && name.ends_with(".partial")
    })
}

pub(crate) fn hold_location(path: &Path) -> std::io::Result<std::fs::File> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
    }
    #[cfg(not(windows))]
    std::fs::File::open(path)
}

/// Keeps the located object from being renamed while its DB reference changes.
#[cfg(windows)]
pub(crate) struct ResolvedIdentity {
    pub path: std::path::PathBuf,
    _file: std::fs::File,
}

#[cfg(windows)]
#[derive(Debug)]
pub(crate) struct IdentityVolumeUnavailable;

#[cfg(windows)]
impl std::fmt::Display for IdentityVolumeUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("元のボリュームを確認できません。再リンクで参照先を確認してください")
    }
}

#[cfg(windows)]
impl std::error::Error for IdentityVolumeUnavailable {}

#[cfg(windows)]
pub(crate) fn drive_letter(path: &Path) -> Option<u8> {
    use std::path::{Component, Prefix};
    let Component::Prefix(prefix) = path.components().next()? else {
        return None;
    };
    match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => Some(letter),
        _ => None,
    }
}

#[cfg(windows)]
pub(crate) fn local_drive_volumes() -> Result<Vec<(std::path::PathBuf, String)>> {
    use windows_sys::Win32::{
        Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives},
        System::WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE},
    };
    let drives = unsafe { GetLogicalDrives() };
    if drives == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok((0..26)
        .filter(|index| drives & (1 << index) != 0)
        .filter_map(|index| {
            let letter = b'A' + index;
            let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
            if !matches!(
                unsafe { GetDriveTypeW(root.as_ptr()) },
                DRIVE_FIXED | DRIVE_REMOVABLE
            ) {
                return None;
            }
            let path = std::path::PathBuf::from(format!("{}:\\", char::from(letter)));
            let key = identity(&path)?;
            let serial = key.split_once(':')?.0.to_owned();
            Some((path, serial))
        })
        .collect())
}

#[cfg(windows)]
pub(crate) fn resolve_identity(
    old_path: &Path,
    expected: &str,
) -> Result<Option<ResolvedIdentity>> {
    use std::os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle},
    };
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::{
            FileIdType, GetFinalPathNameByHandleW, OpenFileById, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_ID_DESCRIPTOR, FILE_ID_DESCRIPTOR_0, FILE_SHARE_READ, FILE_SHARE_WRITE,
        },
    };
    let parts: Vec<_> = expected.split(':').collect();
    if parts.len() != 3 || parts[0].len() != 8 || parts[1].len() != 16 || parts[2].len() != 16 {
        anyhow::bail!("保存されたFile IDの形式が不正です");
    }
    let file_id = u64::from_str_radix(parts[1], 16)?;
    let descriptor = FILE_ID_DESCRIPTOR {
        dwSize: std::mem::size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: FileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 {
            FileId: file_id as i64,
        },
    };
    // A still-existing ancestor is a volume hint; no raw-volume/admin access.
    let hint = old_path.ancestors().find_map(|path| {
        let handle = metadata_handle(path)?;
        (identity_file(&handle)?.split_once(':')?.0 == parts[0]).then_some(handle)
    });
    let hint = match hint {
        Some(handle) => handle,
        None if drive_letter(old_path).is_some() => {
            let volumes = local_drive_volumes()?;
            let mut matches = volumes.iter().filter(|(_, serial)| serial == parts[0]);
            let Some((root, _)) = matches.next() else {
                return Err(IdentityVolumeUnavailable.into());
            };
            anyhow::ensure!(
                matches.next().is_none(),
                "同じシリアル番号のボリュームが複数あります。再リンクで参照先を確認してください"
            );
            let handle = metadata_handle(root).ok_or(IdentityVolumeUnavailable)?;
            anyhow::ensure!(
                identity_file(&handle).is_some_and(|key| key
                    .split_once(':')
                    .is_some_and(|(serial, _)| serial == parts[0])),
                "確認中にボリュームが変更されました。再走査してください"
            );
            handle
        }
        None => return Err(IdentityVolumeUnavailable.into()),
    };
    let raw = unsafe {
        OpenFileById(
            hint.as_raw_handle(),
            &descriptor,
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            FILE_FLAG_BACKUP_SEMANTICS,
        )
    };
    if raw == INVALID_HANDLE_VALUE {
        let error = std::io::Error::last_os_error();
        // Deleted NTFS IDs may report INVALID_PARAMETER as well as NOT_FOUND.
        if matches!(error.raw_os_error(), Some(2 | 3 | 87)) {
            return Ok(None);
        }
        return Err(error.into());
    }
    let file = unsafe { std::fs::File::from_raw_handle(raw) };
    // Include volume and creation time: a recycled numeric File ID is not proof.
    if identity_file(&file).as_deref() != Some(expected) {
        return Ok(None);
    }
    let mut buffer = vec![0u16; 512];
    let count = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            0,
        )
    } as usize;
    if count == 0 || count > 32768 {
        anyhow::bail!("File IDから移動先のパスを確認できません");
    }
    let count = if count >= buffer.len() {
        buffer.resize(count + 1, 0);
        let count = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                0,
            )
        } as usize;
        if count == 0 || count >= buffer.len() {
            anyhow::bail!("File IDから移動先のパスを確認できません");
        }
        count
    } else {
        count
    };
    let path =
        std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..count])).canonicalize()?;
    if is_recycle_path(&path) {
        return Ok(None);
    }
    // An ID-opened metadata handle did not prevent path renames on the tested
    // NTFS system. Reopen by name without delete sharing, then verify again.
    let named = hold_location(&path)?;
    if identity_file(&named).as_deref() != Some(expected) {
        anyhow::bail!("移動先の画像が確認中に変更されました。再走査してください");
    }
    Ok(Some(ResolvedIdentity { path, _file: named }))
}

#[cfg(all(test, windows))]
mod identity_tests {
    use super::*;

    #[test]
    fn identifies_a_file_after_its_saved_drive_letter_is_unavailable() -> Result<()> {
        use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;
        let drives = unsafe { GetLogicalDrives() };
        let Some(index) = (0..26).rev().find(|index| drives & (1 << index) == 0) else {
            return Ok(());
        };
        let dir = tempfile::tempdir()?;
        let original = dir.path().join("file.txt");
        std::fs::write(&original, "original")?;
        let original = original.canonicalize()?;
        let identity = identity(&original).unwrap();
        let old_path = format!(
            "{}:{}",
            char::from(b'A' + index),
            &original.to_str().unwrap()[6..]
        );
        assert_eq!(
            resolve_identity(Path::new(&old_path), &identity)?
                .unwrap()
                .path,
            original
        );
        let incorrect_birth = format!("{}:0000000000000000", identity.rsplit_once(':').unwrap().0);
        assert!(resolve_identity(Path::new(&old_path), &incorrect_birth)?.is_none());
        Ok(())
    }

    #[test]
    fn system_recycle_paths_are_recognized_without_matching_ordinary_names() {
        for path in [
            r"C:\$Recycle.Bin\S-1-5-21\$Rimage.png",
            r"\\?\D:\$RECYCLE.BIN",
            r"\\?\Volume{example}\$Recycle.Bin\folder\image.png",
        ] {
            assert!(is_recycle_path(Path::new(path)), "{path}");
        }
        for path in [
            r"C:\images\$Recycle.Bin\image.png",
            r"C:\$Recycle.Bin-images\image.png",
            r"C:\images\image.png",
        ] {
            assert!(!is_recycle_path(Path::new(path)), "{path}");
        }
    }

    #[test]
    fn file_id_finds_a_moved_file_when_the_original_path_is_reused() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let old = dir.path().join("元の名前📷.png");
        std::fs::write(&old, b"original bytes")?;
        let id = identity(&old).expect("NTFS File ID");
        let moved = dir.path().join("外部フォルダ");
        std::fs::create_dir(&moved)?;
        let moved = moved.join("外部改名.png");
        std::fs::rename(&old, &moved)?;
        std::fs::write(&old, b"replacement bytes")?;
        let found = resolve_identity(&old, &id)?.expect("OpenFileById must locate the original");
        assert_eq!(found.path, moved.canonicalize()?);
        assert_eq!(std::fs::read(&found.path)?, b"original bytes");
        assert!(std::fs::rename(&moved, dir.path().join("blocked.png")).is_err());
        drop(found);
        let wrong_creation = format!("{}:0000000000000000", id.rsplit_once(':').unwrap().0);
        assert!(resolve_identity(&old, &wrong_creation)?.is_none());
        std::fs::remove_file(&moved)?;
        assert!(resolve_identity(&old, &id)?.is_none());
        assert!(resolve_identity(&old, "invalid").is_err());
        assert_eq!(std::fs::read(&old)?, b"replacement bytes");
        Ok(())
    }

    #[test]
    fn directory_id_survives_external_rename() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let before = dir.path().join("登録フォルダ");
        let after = dir.path().join("改名フォルダ");
        std::fs::create_dir(&before)?;
        let id = identity(&before).expect("directory File ID");
        std::fs::rename(&before, &after)?;
        assert_eq!(
            resolve_identity(&before, &id)?.unwrap().path,
            after.canonicalize()?
        );
        Ok(())
    }
}

#[cfg(test)]
mod backup_tests {
    use super::*;

    #[tokio::test]
    async fn interrupted_backups_cannot_suppress_a_valid_daily_snapshot() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cat = crate::Catalog::open(dir.path()).await?;
        backup(&cat.db, dir.path(), false).await?;
        let day = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() / 86400;
        let folder = dir.path().join("backups");
        let daily = folder.join(format!("{day:08}-daily.complete.sqlite"));
        tokio::fs::remove_file(&daily).await?;
        // A zero-length SQLite file can pass quick_check; it is not a library.
        tokio::fs::write(folder.join(format!("{day:08}-daily.sqlite")), b"").await?;
        let interrupted = folder.join("interrupted.partial");
        tokio::fs::write(&interrupted, b"unfinished vacuum").await?;
        sqlx::query("INSERT INTO assets(id,path,name) VALUES('saved','original.png','保存済み')")
            .execute(&cat.db)
            .await?;
        backup(&cat.db, dir.path(), false).await?;
        assert!(valid_backup(&daily).await);
        let snapshot = SqlitePool::connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(&daily)
                .read_only(true),
        )
        .await?;
        let name: String = sqlx::query_scalar("SELECT name FROM assets WHERE id='saved'")
            .fetch_one(&snapshot)
            .await?;
        assert_eq!(name, "保存済み");
        snapshot.close().await;
        assert_eq!(tokio::fs::read(&interrupted).await?, b"unfinished vacuum");
        let before = tokio::fs::read(&daily).await?;
        let (a, b) = tokio::join!(
            backup(&cat.db, dir.path(), false),
            backup(&cat.db, dir.path(), false)
        );
        a?;
        b?;
        assert_eq!(tokio::fs::read(&daily).await?, before);
        Ok(())
    }
}
#[cfg(windows)]
pub fn identity_file(file: &std::fs::File) -> Option<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return None;
    }
    Some(format!(
        "{:08x}:{:08x}{:08x}:{:08x}{:08x}",
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        info.ftCreationTime.dwHighDateTime,
        info.ftCreationTime.dwLowDateTime
    ))
}
#[cfg(not(windows))]
pub fn identity(_path: &Path) -> Option<String> {
    None
}
