use anyhow::Result;
use catalog::{
    error::{AppError, ErrorCode},
    plugins::PluginRegistry,
    search::{Filter, SearchRequest},
    sheets::{CellEdit, CellRange},
    Catalog, MediaKind,
};
use std::path::Path;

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
async fn id(cat: &Catalog, name: &str) -> Result<String> {
    Ok(cat
        .search(SearchRequest::default())
        .await?
        .items
        .into_iter()
        .find(|a| a.name == name)
        .unwrap()
        .id)
}
/// Turns the built-in CSV・Excel plugin on or off for `cat`, as the app does.
async fn sheets(cat: &Catalog, plugins: &std::path::Path, on: bool) -> Result<bool> {
    let mut registry = PluginRegistry::load(Path::new("../../plugins"), plugins)?;
    registry.set_enabled("sheets", on)?;
    cat.apply_plugin_formats(registry.formats()).await
}
fn write(dir: &Path, name: &str, bytes: impl AsRef<[u8]>) {
    std::fs::write(dir.join(name), bytes).unwrap();
}

#[cfg(windows)]
#[tokio::test]
async fn tracked_document_rejects_replacement_even_with_identical_bytes() -> Result<()> {
    use catalog::operations::OperationRequest;
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("source");
    std::fs::create_dir(&source)?;
    write(&source, "note.txt", "original");
    let cat = Catalog::open(&dir.path().join("catalog")).await?;
    cat.register(vec![source.to_string_lossy().into()]).await?;
    let id = id(&cat, "note.txt").await?;
    let opened = cat.read_tracked_text(&id, None).await?;
    let identity = opened.identity.as_deref().unwrap();
    let saved = cat.write_tracked_text(&id, "saved".into(), Some(opened.revision), Some(identity)).await?;
    let rename = cat.plan_operation(OperationRequest::Rename { asset_id: id.clone(), filename: "renamed.txt".into() }).await?;
    cat.execute_operation(&rename.id).await?;
    assert_eq!(cat.read_tracked_text(&id, Some(identity)).await?.revision, saved);
    let version = cat.document_backups(&id).await?[0].version.clone();
    let path = source.join("renamed.txt");
    let replacement = dir.path().join("replacement.tmp");
    std::fs::write(&replacement, "saved")?;
    std::fs::remove_file(&path)?;
    std::fs::rename(replacement, &path)?;
    cat.rescan().await?;

    assert_eq!(cat.read_text(&id).await?.revision, saved);
    let new_identity = cat.reader_file_identity(&id).await?.unwrap();
    assert!(!cat.reader_identity_matches(&id, Some(identity), Some(&new_identity)).await?);
    let selection = catalog::selection::Selection::Ids { ids: vec![id.clone()], filter: None };
    let existing = serde_json::to_string(&(&id, identity))?;
    assert_eq!(cat.count_new_reader_selection(selection, vec![existing.clone()]).await?, 1);
    assert_eq!(cat.count_new_dropped_reader_files(vec![path.to_string_lossy().into_owned()], vec![existing]).await?, 1);
    for error in [
        cat.read_tracked_text(&id, Some(identity)).await.unwrap_err(),
        cat.write_tracked_text(&id, "unsaved".into(), Some(saved.clone()), Some(identity)).await.unwrap_err(),
        cat.write_tracked_text(&id, "force".into(), None, Some(identity)).await.unwrap_err(),
        cat.restore_tracked_document_backup(&id, &version, &saved, Some(identity)).await.unwrap_err(),
    ] {
        assert_eq!(AppError::from(error).code, ErrorCode::SourceReplaced);
        assert_eq!(std::fs::read_to_string(&path)?, "saved");
    }
    std::fs::write(&path, "replacement bytes")?;
    assert_eq!(AppError::from(cat.read_tracked_text(&id, Some(identity)).await.unwrap_err()).code, ErrorCode::SourceReplaced);
    Ok(())
}

#[tokio::test]
async fn documents_register_and_sheets_follow_the_plugin_switch() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    write(&originals, "memo.md", "# 見出し\n\n- [ ] やること\n");
    write(&originals, "note.txt", "ただのメモ");
    write(&originals, "data.json", "{\"a\": 1}");
    write(&originals, "table.csv", "a,b\n1,2\n");
    std::fs::copy(
        "tests/fixtures/excel-formulas.xlsx",
        originals.join("book.xlsx"),
    )?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    assert!(!cat.sheets_enabled());
    cat.register(vec![originals.to_string_lossy().into()]).await?;
    assert_eq!(
        names(&cat, ALL).await?,
        ["data.json", "memo.md", "note.txt"]
    );
    let page = cat.search(SearchRequest::default()).await?;
    for asset in &page.items {
        assert_eq!(asset.kind, MediaKind::Document);
        assert!(Path::new(asset.thumbnail.as_deref().unwrap()).exists());
    }
    assert_eq!(
        names(
            &cat,
            Filter::Kinds {
                values: vec![MediaKind::Image]
            }
        )
        .await?,
        Vec::<String>::new()
    );

    // Turning the plugin on asks for a rescan, which registers the sheets.
    assert!(sheets(&cat, &dir.path().join("plugins"), true).await?);
    cat.rescan().await?;
    assert_eq!(
        names(
            &cat,
            Filter::Kinds {
                values: vec![MediaKind::Sheet]
            }
        )
        .await?,
        ["book.xlsx", "table.csv"]
    );
    assert_eq!(cat.count(&ALL).await?, 5);

    // Off again: the sheets stay registered but out of sight, then come back.
    assert!(!sheets(&cat, &dir.path().join("plugins"), false).await?);
    assert_eq!(names(&cat, ALL).await?.len(), 3);
    assert_eq!(cat.count(&ALL).await?, 3);
    assert!(cat.sheet_open(&id(&cat, "memo.md").await?).await.is_err());
    sheets(&cat, &dir.path().join("plugins"), true).await?;
    assert_eq!(names(&cat, ALL).await?.len(), 5);

    // The setting is kept with the library.
    drop(cat);
    let cat = Catalog::open(&dir.path().join("library")).await?;
    assert!(cat.sheets_enabled());
    Ok(())
}

#[tokio::test]
async fn text_edits_are_written_back_unless_the_file_changed() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    let sjis = encoding_rs::SHIFT_JIS.encode("一行目\r\n二行目\r\n").0;
    write(&originals, "memo.txt", &sjis);
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![originals.to_string_lossy().into()]).await?;
    let id = id(&cat, "memo.txt").await?;
    let file = cat.read_text(&id).await?;
    assert_eq!(file.text, "一行目\n二行目\n");
    assert!(file.crlf && !file.read_only);

    let revision = cat
        .write_text(&id, "一行目\n変更\n".into(), Some(file.revision.clone()))
        .await?;
    assert_eq!(
        std::fs::read(originals.join("memo.txt"))?,
        encoding_rs::SHIFT_JIS.encode("一行目\r\n変更\r\n").0.as_ref()
    );
    assert_ne!(revision, file.revision);
    // An old revision is refused: the file changed since it was loaded.
    let stale = cat
        .write_text(&id, "古い内容".into(), Some(file.revision))
        .await
        .unwrap_err();
    assert_eq!(AppError::from(stale).code, ErrorCode::Conflict);
    // Overwriting on purpose works, and the size in the library follows.
    cat.write_text(&id, "上書き".into(), None).await?;
    let asset = cat.asset(&id).await?;
    assert_eq!(asset.size, encoding_rs::SHIFT_JIS.encode("上書き").0.len() as i64);
    // Still the same entry after a rescan.
    cat.rescan().await?;
    assert_eq!(names(&cat, ALL).await?, ["memo.txt"]);
    assert_eq!(cat.read_text(&id).await?.text, "上書き");
    Ok(())
}

#[tokio::test]
async fn excel_formulas_match_excel_and_csv_edits_save() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    std::fs::copy(
        "tests/fixtures/excel-formulas.xlsx",
        originals.join("book.xlsx"),
    )?;
    write(&originals, "sum.csv", "品名,数\nA,1\nB,2\n合計,=SUM(B2:B3)\n");
    let cat = Catalog::open(&dir.path().join("library")).await?;
    sheets(&cat, &dir.path().join("plugins"), true).await?;
    cat.register(vec![originals.to_string_lossy().into()]).await?;

    let book = cat.sheet_open(&id(&cat, "book.xlsx").await?).await?;
    assert!(!book.editable);
    let sheets: Vec<_> = book.sheets.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(sheets, ["売上", "集計"]);
    assert_eq!(book.sheets[0].merged.len(), 1);
    // Excel saved this freeze as state="frozenSplit".
    std::fs::copy(
        "tests/fixtures/frozen-panes.xlsx",
        originals.join("frozen.xlsx"),
    )?;
    cat.rescan().await?;
    let frozen = cat.sheet_open(&id(&cat, "frozen.xlsx").await?).await?;
    assert_eq!(
        (frozen.sheets[0].frozen_rows, frozen.sheets[0].frozen_columns),
        (1, 1)
    );
    let cells = cat
        .sheet_cells(
            &book.session,
            CellRange {
                sheet: 1,
                top: 1,
                left: 1,
                bottom: 18,
                right: 4,
            },
        )
        .await?;
    let text = |row: i32, column: i32| {
        cells
            .iter()
            .find(|c| c.row == row && c.column == column)
            .map(|c| c.text.clone())
            .unwrap_or_default()
    };
    // Values Excel calculated for the same workbook (see the fixture script).
    let expected = [
        "3260",
        "多い",
        "900",
        "300",
        "238",
        "2",
        "2360",
        "2026/11/12",
        "2026/11/12",
        "2026/12/31",
        "33.93",
        "りんご、みかん、ぶどう、もも",
        "もも",
        "7",
        "エラー",
        "21",
        "3260",
        "みかです",
    ];
    for (i, value) in expected.iter().enumerate() {
        assert_eq!(text(i as i32 + 1, 1), *value, "A{}", i + 1);
    }
    assert_eq!(
        (1..=4).map(|r| text(r, 3)).collect::<Vec<_>>(),
        ["450", "300", "120", "80"]
    );
    let formula = cells.iter().find(|c| c.row == 13 && c.column == 1).unwrap();
    assert!(formula.input.starts_with("=INDEX("));
    // Edits recalculate, but an Excel file is never written.
    cat.sheet_set(
        &book.session,
        0,
        vec![CellEdit {
            row: 2,
            column: 3,
            input: "100".into(),
        }],
    )
    .await?;
    let total = cat
        .sheet_cells(
            &book.session,
            CellRange {
                sheet: 1,
                top: 1,
                left: 1,
                bottom: 1,
                right: 1,
            },
        )
        .await?;
    assert_eq!(total[0].text, "14900");
    let before = std::fs::read(originals.join("book.xlsx"))?;
    assert!(cat.sheet_save(&book.session, false).await.is_err());
    assert_eq!(std::fs::read(originals.join("book.xlsx"))?, before);

    let csv = cat.sheet_open(&id(&cat, "sum.csv").await?).await?;
    assert!(csv.editable);
    cat.sheet_set(
        &csv.session,
        0,
        vec![CellEdit {
            row: 3,
            column: 2,
            input: "40".into(),
        }],
    )
    .await?;
    let sum = cat
        .sheet_cells(
            &csv.session,
            CellRange {
                sheet: 0,
                top: 4,
                left: 2,
                bottom: 4,
                right: 2,
            },
        )
        .await?;
    assert_eq!((sum[0].text.as_str(), sum[0].input.as_str()), ("41", "=SUM(B2:B3)"));
    cat.sheet_save(&csv.session, false).await?;
    assert_eq!(
        std::fs::read_to_string(originals.join("sum.csv"))?,
        "品名,数\nA,1\nB,40\n合計,=SUM(B2:B3)\n"
    );
    // A change made elsewhere is not overwritten.
    write(&originals, "sum.csv", "外部の変更\n");
    assert!(cat.sheet_save(&csv.session, false).await.is_err());
    assert_eq!(
        std::fs::read_to_string(originals.join("sum.csv"))?,
        "外部の変更\n"
    );
    Ok(())
}

#[tokio::test]
async fn markdown_links_find_library_files() -> Result<()> {
    use catalog::links::DocumentRef::{Name, Path as RelPath};
    let dir = tempfile::tempdir()?;
    let notes = dir.path().join("Notes");
    std::fs::create_dir_all(notes.join("img"))?;
    std::fs::create_dir_all(notes.join("day"))?;
    image::RgbImage::new(12, 8).save(notes.join("img").join("写真 1.png"))?;
    write(&notes, "memo.md", "![](img/写真%201.png)");
    write(&notes, "other.md", "上");
    write(&notes.join("day"), "other.md", "下");
    write(&notes.join("day"), "today.md", "[[other]]");
    write(&notes, "table.csv", "a\n1\n");
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![notes.to_string_lossy().into()]).await?;
    let memo = id(&cat, "memo.md").await?;
    let found = cat
        .resolve_document_refs(
            &memo,
            vec![
                RelPath("img/写真%201.png".into()),
                RelPath("./img/../other.md#見出し".into()),
                RelPath("https://example.com/a.png".into()),
                RelPath("missing.png".into()),
                // Turned-off plugin formats stay out of sight.
                RelPath("table.csv".into()),
                Name("other|別名".into()),
                Name("day/other".into()),
                Name("写真 1.png".into()),
                Name("ない".into()),
            ],
        )
        .await?;
    let names: Vec<Option<String>> = found.iter().map(|f| f.as_ref().map(|a| a.name.clone())).collect();
    assert_eq!(
        names,
        [
            Some("写真 1.png".into()),
            Some("other.md".into()),
            None,
            None,
            None,
            Some("other.md".into()),
            Some("other.md".into()),
            Some("写真 1.png".into()),
            None,
        ]
    );
    let photo = found[0].as_ref().unwrap();
    assert_eq!((photo.kind.clone(), photo.width, photo.height), (MediaKind::Image, 12, 8));
    // A note in the same folder wins: from memo.md, [[other]] is Notes\other.md.
    let top = cat.asset(&found[5].as_ref().unwrap().id).await?;
    assert!(!top.path.contains(r"\day\"), "{}", top.path);
    assert!(cat.asset(&found[6].as_ref().unwrap().id).await?.path.contains(r"\day\"));
    // From day\today.md the same link finds the note next to it.
    let today = id(&cat, "today.md").await?;
    let near = cat.resolve_document_refs(&today, vec![Name("other".into())]).await?;
    assert!(cat.asset(&near[0].as_ref().unwrap().id).await?.path.contains(r"\day\"));
    Ok(())
}

#[tokio::test]
async fn text_history_restores_original_bytes_and_keeps_the_replaced_version() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("memo.txt");
    let first = "\u{feff}始まり\r\n";
    std::fs::write(&path, first)?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![path.to_string_lossy().into()]).await?;
    let id = id(&cat, "memo.txt").await?;
    let original = cat.read_text(&id).await?;
    let saved = cat.write_text(&id, "2版目\n".into(), Some(original.revision)).await?;
    let latest = cat.write_text(&id, "3版目\n".into(), Some(saved.clone())).await?;
    let history = cat.document_backups(&id).await?;
    assert_eq!(history.len(), 2);
    assert!(history[1].daily);
    assert!(cat.restore_document_backup(&id, &history[1].version, &saved).await.is_err());
    assert_eq!(cat.read_text(&id).await?.text, "3版目\n");
    cat.restore_document_backup(&id, &history[1].version, &latest).await?;
    assert_eq!(std::fs::read(&path)?, first.as_bytes());
    let restored = cat.document_backups(&id).await?;
    assert_eq!(restored.len(), 3);
    assert_eq!(restored[2].version, history[1].version);
    Ok(())
}

#[tokio::test]
async fn editable_revisions_detect_same_size_changes_with_restored_mtime() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    write(&originals, "memo.txt", "before");
    write(&originals, "table.csv", "a,b\n1,2\n");
    let cat = Catalog::open(&dir.path().join("library")).await?;
    sheets(&cat, &dir.path().join("plugins"), true).await?;
    cat.register(vec![originals.to_string_lossy().into()]).await?;

    let text = id(&cat, "memo.txt").await?;
    let csv = id(&cat, "table.csv").await?;
    let text_before = cat.read_text(&text).await?;
    let sheet = cat.sheet_open(&csv).await?;
    for (name, replacement) in [("memo.txt", "second"), ("table.csv", "a,b\n1,7\n")] {
        let path = originals.join(name);
        let before = std::fs::metadata(&path)?;
        std::fs::write(&path, replacement)?;
        let file = std::fs::OpenOptions::new().write(true).open(&path)?;
        file.set_times(std::fs::FileTimes::new().set_modified(before.modified()?))?;
        drop(file);
        let after = std::fs::metadata(&path)?;
        assert_eq!(before.modified()?, after.modified()?);
        assert_eq!(before.len(), after.len());
    }

    let err = cat
        .write_text(&text, "editor".into(), Some(text_before.revision))
        .await
        .unwrap_err();
    assert_eq!(AppError::from(err).code, ErrorCode::Conflict);
    assert_eq!(std::fs::read_to_string(originals.join("memo.txt"))?, "second");
    let from_disk = cat.read_text(&text).await?;
    let saved = cat.write_text(&text, "newest".into(), Some(from_disk.revision)).await?;
    assert_eq!(cat.read_text(&text).await?.revision, saved);
    cat.write_text(&text, "latest".into(), Some(saved)).await?;

    cat.sheet_set(
        &sheet.session,
        0,
        vec![CellEdit { row: 2, column: 2, input: "9".into() }],
    ).await?;
    let err = cat.sheet_save(&sheet.session, false).await.unwrap_err();
    assert_eq!(AppError::from(err).code, ErrorCode::Conflict);
    assert_eq!(std::fs::read_to_string(originals.join("table.csv"))?, "a,b\n1,7\n");
    let saved = cat.sheet_save(&sheet.session, true).await?;
    assert_eq!(cat.sheet_open(&csv).await?.revision, saved);
    assert_eq!(std::fs::read_to_string(originals.join("table.csv"))?, "a,b\n1,9\n");
    Ok(())
}
