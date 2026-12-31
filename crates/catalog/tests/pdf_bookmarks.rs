use anyhow::Result;
use catalog::{pdf_bookmarks::PdfTextAnchor, selection::Selection, Catalog};
use std::fmt::Write;
use std::path::{Path, PathBuf};

fn pdf_fixture() -> String {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>",
        "<< /Length 4 >>\nstream\nq Q\nendstream",
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 5\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf
}

async fn register(cat: &Catalog, path: &Path) -> Result<String> {
    std::fs::write(path, pdf_fixture())?;
    cat.register(vec![path.to_string_lossy().into()]).await?;
    let canonical = path.canonicalize()?;
    Ok(cat
        .query("".into(), 0, None)
        .await?
        .items
        .into_iter()
        .find(|asset| Path::new(&asset.path) == canonical)
        .unwrap()
        .id)
}

async fn fixture() -> Result<(tempfile::TempDir, PathBuf, Catalog, String)> {
    let folder = tempfile::tempdir()?;
    let data = folder.path().join("data");
    let cat = Catalog::open(&data).await?;
    let id = register(&cat, &folder.path().join("document.pdf")).await?;
    Ok((folder, data, cat, id))
}

#[tokio::test]
async fn migrates_v23_and_persists_bookmark_crud_in_page_order() -> Result<()> {
    let (folder, data, cat, asset_id) = fixture().await?;
    sqlx::raw_sql(
        "DROP TRIGGER pdf_bookmarks_purge;
         DROP TABLE pdf_bookmarks;
         PRAGMA user_version=23;",
    )
    .execute(&cat.db)
    .await?;
    cat.db.close().await;
    let cat = Catalog::open(&data).await?;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("PRAGMA user_version")
            .fetch_one(&cat.db)
            .await?,
        28
    );
    assert_eq!(cat.asset(&asset_id).await?.name, "document.pdf");
    let anchor = PdfTextAnchor {
        page: 2,
        text: "対象の文字列".into(),
        prefix: "前 ".into(),
        suffix: " 後".into(),
    };
    let late = cat.add_pdf_bookmark(&asset_id, 4, "あと", vec![]).await?;
    let text = cat
        .add_pdf_bookmark(&asset_id, 2, "抜粋", vec![anchor.clone()])
        .await?;
    let same = cat
        .add_pdf_bookmark(&asset_id, 2, "同じページ", vec![])
        .await?;
    let other = register(&cat, &folder.path().join("other.pdf")).await?;
    assert!(cat
        .rename_pdf_bookmark(&other, &text.id, "別のPDF")
        .await
        .is_err());
    cat.delete_pdf_bookmark(&other, &text.id).await?;
    cat.rename_pdf_bookmark(&asset_id, &text.id, " 新しい名前 ")
        .await?;
    assert!(cat
        .add_pdf_bookmark(&asset_id, 0, "不正なページ", vec![])
        .await
        .is_err());
    cat.db.close().await;

    let cat = Catalog::open(&data).await?;
    let list = cat.pdf_bookmarks(&asset_id).await?;
    let ids: Vec<_> = list.iter().map(|bookmark| bookmark.id.as_str()).collect();
    assert_eq!(ids, [text.id.as_str(), same.id.as_str(), late.id.as_str()]);
    assert_eq!(list[0].name, "新しい名前");
    assert_eq!(list[0].anchors, vec![anchor]);
    cat.delete_pdf_bookmark(&asset_id, &text.id).await?;
    assert_eq!(cat.pdf_bookmarks(&asset_id).await?.len(), 2);
    assert_eq!(
        std::fs::read_to_string(folder.path().join("document.pdf"))?,
        pdf_fixture()
    );
    Ok(())
}

#[tokio::test]
async fn keeps_trashed_bookmarks_and_cleans_up_purged_and_deleted_assets() -> Result<()> {
    let (folder, _, cat, asset_id) = fixture().await?;
    let other = register(&cat, &folder.path().join("other.pdf")).await?;
    cat.add_pdf_bookmark(&asset_id, 1, "ページ", vec![]).await?;
    cat.add_pdf_bookmark(&other, 1, "別のPDF", vec![]).await?;
    let selection = || Selection::Ids {
        filter: None,
        ids: vec![asset_id.clone()],
    };
    cat.trash_selection(selection()).await?;
    assert_eq!(cat.pdf_bookmarks(&asset_id).await?.len(), 1);
    cat.restore_selection(selection()).await?;
    assert_eq!(cat.pdf_bookmarks(&asset_id).await?.len(), 1);
    cat.trash_selection(selection()).await?;
    assert_eq!(cat.purge_selection(selection()).await?, 1);
    assert!(cat.pdf_bookmarks(&asset_id).await?.is_empty());
    assert!(cat
        .add_pdf_bookmark(&asset_id, 1, "削除済み", vec![])
        .await
        .is_err());
    assert_eq!(cat.pdf_bookmarks(&other).await?.len(), 1);
    sqlx::query("DELETE FROM assets WHERE id=?")
        .bind(&other)
        .execute(&cat.db)
        .await?;
    assert!(cat.pdf_bookmarks(&other).await?.is_empty());
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn keeps_bookmarks_after_rename_move_and_relink() -> Result<()> {
    use catalog::operations::{OperationRequest, OperationState};
    let (folder, _, cat, asset_id) = fixture().await?;
    let original = cat
        .add_pdf_bookmark(&asset_id, 1, "元のPDF", vec![])
        .await?;
    let renamed = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: asset_id.clone(),
            filename: "renamed.pdf".into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&renamed.id).await?.state,
        OperationState::Completed
    );
    let directory = folder.path().join("moved");
    std::fs::create_dir(&directory)?;
    let moved = cat
        .plan_operation(OperationRequest::Move {
            asset_ids: vec![asset_id.clone()],
            directory: directory.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&moved.id).await?.state,
        OperationState::Completed
    );
    let asset = cat.asset(&asset_id).await?;
    assert_eq!(cat.pdf_bookmarks(&asset_id).await?[0].id, original.id);
    std::fs::rename(&asset.path, folder.path().join("missing.pdf"))?;
    let replacement = folder.path().join("replacement.pdf");
    let other = register(&cat, &replacement).await?;
    let second = cat
        .add_pdf_bookmark(&other, 1, "再リンク先", vec![])
        .await?;
    let relink = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: asset_id.clone(),
            path: replacement.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&relink.id).await?.state,
        OperationState::Completed
    );
    let list = cat.pdf_bookmarks(&asset_id).await?;
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].id, original.id);
    assert_eq!(list[1].id, second.id);
    Ok(())
}

#[cfg(windows)]
#[tokio::test]
async fn relinks_reading_dictionaries_and_drops_conflicting_defaults() -> Result<()> {
    use catalog::operations::{OperationRequest, OperationState};
    use catalog::pdf_readings::PdfReadingEntry;

    let (folder, _, cat, original) = fixture().await?;
    let replacement = folder.path().join("replacement.pdf");
    let other = register(&cat, &replacement).await?;
    for (asset, reading) in [(&original, "しんえん"), (&other, "アビス")] {
        let source = cat.pdf_reading_source(asset).await?;
        let first = cat.pdf_reading_dictionary(asset, &source, true).await?;
        cat.save_pdf_reading_dictionary(
            asset,
            &source,
            first.version.as_deref().unwrap(),
            0,
            vec![PdfReadingEntry {
                id: uuid::Uuid::new_v4().to_string(),
                surface: "深淵".into(),
                reading: reading.into(),
                position: None,
                preferred: true,
            }],
        )
        .await?;
    }
    let old = cat.asset(&original).await?;
    std::fs::rename(&old.path, folder.path().join("moved-away.pdf"))?;
    let operation = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: original.clone(),
            path: replacement.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&operation.id).await?.state,
        OperationState::Completed
    );
    let source = cat.pdf_reading_source(&original).await?;
    let loaded = cat
        .pdf_reading_dictionary(&original, &source, false)
        .await?;
    assert_eq!(loaded.entries.len(), 2);
    assert!(loaded.entries.iter().all(|entry| !entry.preferred));

    let selection = || Selection::Ids {
        filter: None,
        ids: vec![original.clone()],
    };
    cat.trash_selection(selection()).await?;
    cat.restore_selection(selection()).await?;
    assert_eq!(
        cat.pdf_reading_dictionary(&original, &source, false)
            .await?
            .entries
            .len(),
        2
    );
    cat.trash_selection(selection()).await?;
    assert_eq!(cat.purge_selection(selection()).await?, 1);
    assert!(cat
        .pdf_reading_dictionary(&original, &source, false)
        .await?
        .entries
        .is_empty());
    Ok(())
}
