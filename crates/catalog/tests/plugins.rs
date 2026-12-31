use anyhow::Result;
use catalog::{
    plugins::{plain_path, read_manifest, run_thumbnail, PluginRegistry, PluginSource},
    search::{Filter, SearchRequest},
    selection::Selection,
    Catalog, MediaKind,
};
use std::{io::Write, path::Path};

fn plugin(dir: &Path, manifest: &str, files: &[&str]) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("plugin.json"), manifest).unwrap();
    for file in files {
        std::fs::write(dir.join(file), "<!doctype html>").unwrap();
    }
}

fn error(dir: &Path, source: PluginSource) -> String {
    format!("{:#}", read_manifest(dir, source).unwrap_err())
}

#[test]
fn manifests_are_checked() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    plugin(d, r#"{"id":"Bad Id","name":"x","version":"1"}"#, &[]);
    assert!(error(d, PluginSource::User).contains("id は"));
    plugin(d, r#"{"id":"ok","name":"x","version":"1","windw":{}}"#, &[]);
    assert!(
        error(d, PluginSource::User).contains("windw"),
        "misspelt keys are reported"
    );
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","window":{"entry":"missing.html"}}"#,
        &[],
    );
    assert!(error(d, PluginSource::User).contains("missing.html"));
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","window":{"entry":"../index.html"}}"#,
        &[],
    );
    assert!(error(d, PluginSource::User).contains("相対パス"));
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","formats":[{"extensions":["png"],"kind":"image","thumbnail":{"command":["t","{input}","{output}"]}}]}"#,
        &[],
    );
    assert!(error(d, PluginSource::User).contains("もともと対応"));
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","native":"sheets"}"#,
        &[],
    );
    assert!(error(d, PluginSource::User).contains("ビルトイン"));
    assert!(read_manifest(d, PluginSource::Builtin).is_ok());
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","contextMenu":[{"id":"a","label":"A"}]}"#,
        &[],
    );
    assert!(error(d, PluginSource::User).contains("window か service"));
    plugin(
        d,
        r#"{"id":"ok.window","name":"x","version":"1","window":{"entry":"index.html"},
            "contextMenu":[{"id":"a","label":"A","formats":["png"]}]}"#,
        &["index.html"],
    );
    let manifest = read_manifest(d, PluginSource::User).unwrap();
    assert_eq!(manifest.window.unwrap().width, 640);
    assert!(manifest.context_menu[0].multi_select);
    assert!(!manifest.context_menu[0].background);
    // An item run out of sight needs the service page.
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","window":{"entry":"index.html"},
            "contextMenu":[{"id":"a","label":"A","background":true}]}"#,
        &["index.html"],
    );
    assert!(error(d, PluginSource::User).contains("service"));
}

#[test]
fn formats_the_app_reads_may_only_get_a_viewer() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let d = dir.path().join("svg");
    plugin(
        &d,
        r#"{"id":"svg","name":"SVG","version":"1","formats":[{"extensions":["svg"],"kind":"image","viewer":{"entry":"viewer.html"},"thumbnail":{"command":["t","{output}"]}}]}"#,
        &["viewer.html"],
    );
    assert!(error(&d, PluginSource::User).contains("viewer だけ"));
    plugin(
        &d,
        r#"{"id":"svg","name":"SVG","version":"1","formats":[{"extensions":["svg"],"kind":"image","viewer":{"entry":"viewer.html"}}]}"#,
        &["viewer.html"],
    );
    read_manifest(&d, PluginSource::User)?;
    // On or off, the app keeps handling the format itself: nothing is handed
    // to the plugin, and nothing is hidden.
    let mut registry = PluginRegistry::load(dir.path(), &dir.path().join("user"))?;
    for enabled in [true, false] {
        registry.set_enabled("svg", enabled)?;
        let formats = registry.formats();
        assert!(formats.handlers.is_empty());
        assert!(formats.hidden.is_empty());
    }
    Ok(())
}

#[test]
fn the_built_in_svg_plugin_loads() -> Result<()> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/svg");
    let manifest = read_manifest(&root, PluginSource::Builtin)?;
    assert_eq!(manifest.id, "svg");
    assert!(manifest
        .context_menu
        .iter()
        .any(|m| m.id == "copy-code" && m.background));
    Ok(())
}

#[test]
fn installs_switches_and_sources() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let builtin = dir.path().join("builtin");
    let user = dir.path().join("user");
    plugin(
        &builtin.join("hello"),
        r#"{"id":"hello","name":"組み込み","version":"1","enabledByDefault":false,"window":{"entry":"index.html"}}"#,
        &["index.html"],
    );
    plugin(&builtin.join("broken"), "{", &[]);
    let mut registry = PluginRegistry::load(&builtin, &user)?;
    let list = registry.list();
    assert_eq!(list.plugins.len(), 1);
    assert!(
        !list.plugins[0].enabled,
        "built-ins start as their manifest says"
    );
    assert_eq!(
        list.problems.len(),
        1,
        "a broken folder is listed as a problem"
    );

    // A folder is copied in; the same id as a built-in is refused.
    let source = dir.path().join("source");
    plugin(
        &source,
        r#"{"id":"stamp","name":"スタンプ","version":"1","window":{"entry":"index.html"}}"#,
        &["index.html"],
    );
    assert_eq!(registry.install(&source)?, "stamp");
    assert!(user.join("stamp").join("plugin.json").is_file());
    let stamp = registry.get("stamp").unwrap();
    assert_eq!(stamp.source, PluginSource::User);
    assert!(stamp.enabled, "installed plugins start on");
    let clash = dir.path().join("clash");
    plugin(
        &clash,
        r#"{"id":"hello","name":"x","version":"1","window":{"entry":"index.html"}}"#,
        &["index.html"],
    );
    assert!(format!("{:#}", registry.install(&clash).unwrap_err()).contains("ビルトイン"));

    // A zip with the plugin in a single folder; one with a path leading out
    // of it is refused and leaves nothing behind.
    let zip_path = dir.path().join("note.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&zip_path)?);
    let options = zip::write::SimpleFileOptions::default();
    zip.start_file("note/plugin.json", options)?;
    zip.write_all(br#"{"id":"note","name":"N","version":"2","inspector":{"entry":"panel.html"}}"#)?;
    zip.start_file("note/panel.html", options)?;
    zip.write_all(b"<p>")?;
    zip.finish()?;
    assert_eq!(registry.install(&zip_path)?, "note");
    assert_eq!(registry.get("note").unwrap().manifest.version, "2");
    let evil = dir.path().join("evil.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&evil)?);
    zip.start_file("../outside.txt", options)?;
    zip.write_all(b"x")?;
    zip.finish()?;
    assert!(registry.install(&evil).is_err());
    assert!(!dir.path().join("outside.txt").exists());
    assert!(
        std::fs::read_dir(&user)?
            .flatten()
            .all(|e| !e.file_name().to_string_lossy().starts_with(".install")),
        "staging folders are cleaned up"
    );

    // Switches are kept for the next start.
    registry.set_enabled("hello", true)?;
    registry.set_pinned("stamp", true)?;
    registry.set_enabled("stamp", false)?;
    let registry2 = PluginRegistry::load(&builtin, &user)?;
    assert!(registry2.get("hello").unwrap().enabled);
    assert!(!registry2.get("stamp").unwrap().enabled);
    assert!(registry2.get("stamp").unwrap().pinned);

    // A folder being developed is used in place and wins over an installed copy.
    let mut registry = registry2;
    let dev = dir.path().join("dev-stamp");
    plugin(
        &dev,
        r#"{"id":"stamp","name":"開発中","version":"9","window":{"entry":"index.html"}}"#,
        &["index.html"],
    );
    assert_eq!(registry.add_dev(&dev)?, "stamp");
    assert_eq!(registry.get("stamp").unwrap().source, PluginSource::Dev);
    std::fs::write(
        dev.join("plugin.json"),
        r#"{"id":"stamp","name":"直した","version":"10","window":{"entry":"index.html"}}"#,
    )?;
    registry.reload();
    assert_eq!(registry.get("stamp").unwrap().manifest.name, "直した");
    assert!(registry
        .list()
        .problems
        .iter()
        .any(|p| p.message.contains("同じ id")));

    // Files a page asks for must be inside its folder.
    assert!(registry.resolve("stamp", "index.html").is_some());
    assert!(registry.resolve("stamp", "../plugin.json").is_none());
    assert!(registry.resolve("stamp", "C:/Windows/win.ini").is_none());

    // Unlinking the dev folder brings the installed one back; built-ins stay.
    registry.remove("stamp")?;
    assert!(dev.exists(), "a dev folder is never deleted");
    assert_eq!(registry.get("stamp").unwrap().source, PluginSource::User);
    registry.remove("stamp")?;
    assert!(registry.get("stamp").is_none());
    assert!(!user.join("stamp").exists());
    assert!(registry.remove("hello").is_err());
    Ok(())
}

#[test]
fn installed_plugins_wait_for_their_permissions() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let builtin = dir.path().join("builtin");
    let user = dir.path().join("user");
    std::fs::create_dir_all(&builtin)?;
    let mut registry = PluginRegistry::load(&builtin, &user)?;
    let source = dir.path().join("source");
    let manifest = |permissions: &str| {
        format!(
            r#"{{"id":"sync","name":"同期","version":"1","permissions":[{permissions}],"window":{{"entry":"index.html"}}}}"#
        )
    };
    plugin(
        &source,
        &manifest(r#""network","library.read""#),
        &["index.html"],
    );
    registry.install(&source)?;
    let sync = registry.get("sync").unwrap();
    assert!(!sync.enabled, "one asking for permissions starts off");
    assert_eq!(sync.unapproved, ["library.read", "network"]);

    // Turning it on agrees, and that is remembered across reloads and an
    // update asking for the same.
    registry.set_enabled("sync", true)?;
    assert!(registry.get("sync").unwrap().unapproved.is_empty());
    registry.install(&source)?;
    let mut registry = PluginRegistry::load(&builtin, &user)?;
    assert!(registry.get("sync").unwrap().enabled);

    // An update asking for more turns it off until the user agrees again;
    // only what is new is waiting.
    plugin(
        &source,
        &manifest(r#""network","library.read","library.write""#),
        &["index.html"],
    );
    registry.install(&source)?;
    let sync = registry.get("sync").unwrap();
    assert!(!sync.enabled);
    assert_eq!(sync.unapproved, ["library.write"]);
    registry.set_enabled("sync", true)?;
    assert!(
        PluginRegistry::load(&builtin, &user)?
            .get("sync")
            .unwrap()
            .enabled
    );

    // Removed and installed again, it asks again.
    registry.remove("sync")?;
    registry.install(&source)?;
    assert!(!registry.get("sync").unwrap().enabled);

    // A folder being developed is the user's own and is not held back.
    let dev = dir.path().join("dev");
    plugin(
        &dev,
        r#"{"id":"mine","name":"自作","version":"1","permissions":["network"],"window":{"entry":"index.html"}}"#,
        &["index.html"],
    );
    registry.add_dev(&dev)?;
    let mine = registry.get("mine").unwrap();
    assert!(mine.enabled && mine.unapproved.is_empty());
    Ok(())
}

#[tokio::test]
async fn plugin_formats_are_registered_and_hidden_with_their_switch() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let builtin = dir.path().join("builtin");
    // A stand-in thumbnailer: the test's raw file is a PNG, copied as is.
    let command = if cfg!(windows) {
        r#"["cmd","/c","copy","/y","{input}","{output}"]"#
    } else {
        r#"["cp","{input}","{output}"]"#
    };
    plugin(
        &builtin.join("raw"),
        &format!(
            r#"{{"id":"raw","name":"RAW","version":"1",
                "formats":[{{"extensions":["cr3","nef"],"kind":"image","thumbnail":{{"command":{command}}}}}]}}"#
        ),
        &[],
    );
    // A format the plugin calls a document: listed and searched as one.
    plugin(
        &builtin.join("scan"),
        &format!(
            r#"{{"id":"scan","name":"SCN","version":"1",
                "formats":[{{"extensions":["scn"],"kind":"document","thumbnail":{{"command":{command}}}}}]}}"#
        ),
        &[],
    );
    let mut registry = PluginRegistry::load(&builtin, &dir.path().join("user"))?;
    registry.set_enabled("scan", false)?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    image::RgbImage::new(4, 4).save(originals.join("plain.png"))?;
    image::RgbImage::new(6, 3)
        .save_with_format(originals.join("shot.cr3"), image::ImageFormat::Png)?;
    image::RgbImage::new(2, 2)
        .save_with_format(originals.join("page.scn"), image::ImageFormat::Png)?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    assert!(!cat.supports(&originals.join("shot.cr3")));
    assert!(
        cat.apply_plugin_formats(registry.formats()).await?,
        "a new format asks for a rescan"
    );
    assert!(cat.supports(&originals.join("shot.CR3")));
    let handler = cat.format_handler(&originals.join("shot.cr3")).unwrap();
    assert_eq!(handler.plugin, "raw");
    cat.register(vec![originals.to_string_lossy().into()])
        .await?;
    let all = Filter::All { rules: vec![] };
    assert_eq!(cat.count(&all).await?, 2);
    let page = cat.search(SearchRequest::default()).await?;
    let shot = page.items.iter().find(|a| a.name == "shot.cr3").unwrap();
    assert_eq!(
        (shot.width, shot.height),
        (6, 3),
        "size from the plugin's PNG"
    );
    assert!(Path::new(shot.thumbnail.as_deref().unwrap()).exists());

    registry.set_enabled("raw", false)?;
    assert!(!cat.apply_plugin_formats(registry.formats()).await?);
    assert!(!cat.supports(&originals.join("shot.cr3")));
    let page = cat.search(SearchRequest::default()).await?;
    assert_eq!(
        page.items.len(),
        1,
        "files of a plugin that is off are out of sight"
    );
    registry.set_enabled("raw", true)?;
    assert!(cat.apply_plugin_formats(registry.formats()).await?);
    assert_eq!(cat.count(&all).await?, 2);

    // The plugin's kind: the file is a document, for the list and the
    // kind filter alike.
    registry.set_enabled("scan", true)?;
    assert!(cat.apply_plugin_formats(registry.formats()).await?);
    cat.register(vec![originals.to_string_lossy().into()])
        .await?;
    let page = cat.search(SearchRequest::default()).await?;
    let scan = page.items.iter().find(|a| a.name == "page.scn").unwrap();
    assert_eq!(scan.kind, MediaKind::Document);
    let kinds = |kind: MediaKind| Filter::Kinds { values: vec![kind] };
    assert_eq!(cat.count(&kinds(MediaKind::Document)).await?, 1);
    assert_eq!(
        cat.count(&kinds(MediaKind::Image)).await?,
        2,
        "png and cr3, not the scan"
    );

    // The formats among selected files (for plugin menu items).
    let ids = page.items.iter().map(|a| a.id.clone()).collect();
    assert_eq!(
        cat.selection_formats(&Selection::Ids { ids, filter: None }).await?,
        ["cr3", "png", "scn"]
    );
    // Select all but one: the formats and the first files come from SQL,
    // the same as resolving the whole selection.
    let all_but = |excluded: Vec<String>, included: Vec<String>| Selection::Query {
        request: SearchRequest::default(),
        ranges: None,
        excluded,
        included,
    };
    let selection = all_but(vec![scan.id.clone()], vec![]);
    assert_eq!(cat.selection_formats(&selection).await?, ["cr3", "png"]);
    let whole = cat.resolve_selection(&selection).await?;
    assert_eq!(whole.len(), 2);
    assert_eq!(cat.selection_head(&selection, 1).await?, whole[..1]);
    assert_eq!(cat.selection_head(&selection, 10).await?, whole);
    // Files added to it by hand come after, in the order they were added.
    let selection = all_but(
        vec![scan.id.clone(), whole[0].clone()],
        vec![scan.id.clone(), whole[0].clone()],
    );
    let whole = cat.resolve_selection(&selection).await?;
    assert_eq!(whole.len(), 1, "excluded wins over added");
    assert_eq!(cat.selection_head(&selection, 10).await?, whole);
    let ids: Vec<String> = page.items.iter().rev().map(|a| a.id.clone()).collect();
    assert_eq!(
        cat.selection_head(&Selection::Ids { filter: None, ids: ids.clone() }, 2)
            .await?,
        ids[..2]
    );
    Ok(())
}

#[cfg(windows)]
#[test]
fn thumbnail_programs_may_write_much_to_stderr_and_get_plain_paths() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let builtin = dir.path().join("builtin");
    // Far more than a pipe holds, then a failure: it must end at once with
    // the start of the message, not wait for the time limit.
    plugin(
        &builtin.join("noisy"),
        r#"{"id":"noisy","name":"Noisy","version":"1",
            "formats":[{"extensions":["nsy"],"kind":"image","thumbnail":{"command":["noisy.cmd","{input}","{output}"],"timeoutMs":15000}}]}"#,
        &[],
    );
    std::fs::write(builtin.join("noisy/big.txt"), "x".repeat(400_000))?;
    std::fs::write(
        builtin.join("noisy/noisy.cmd"),
        "@echo first line 1>&2\r\n@type \"%~dp0big.txt\" 1>&2\r\n@exit /b 3\r\n",
    )?;
    let registry = PluginRegistry::load(&builtin, &dir.path().join("user"))?;
    let handler = registry.formats().handlers.remove("nsy").unwrap();
    let started = std::time::Instant::now();
    let error = format!(
        "{:#}",
        run_thumbnail(
            &handler,
            &dir.path().join("a.nsy"),
            &dir.path().join("a.png"),
            None
        )
        .unwrap_err()
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "{error}"
    );
    assert!(
        error.contains("失敗") && error.contains("first line"),
        "{error}"
    );

    assert_eq!(plain_path(Path::new(r"\\?\C:\a\b.png")), r"C:\a\b.png");
    assert_eq!(
        plain_path(Path::new(r"\\?\UNC\host\share\b.png")),
        r"\\host\share\b.png"
    );
    assert_eq!(plain_path(Path::new(r"C:\a\b.png")), r"C:\a\b.png");
    Ok(())
}
