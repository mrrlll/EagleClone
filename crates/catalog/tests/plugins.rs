use anyhow::Result;
use catalog::{
    plugins::{read_manifest, PluginRegistry, PluginSource},
    search::{Filter, SearchRequest},
    Catalog,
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
    assert!(error(d, PluginSource::User).contains("windw"), "misspelt keys are reported");
    plugin(d, r#"{"id":"ok","name":"x","version":"1","window":{"entry":"missing.html"}}"#, &[]);
    assert!(error(d, PluginSource::User).contains("missing.html"));
    plugin(d, r#"{"id":"ok","name":"x","version":"1","window":{"entry":"../index.html"}}"#, &[]);
    assert!(error(d, PluginSource::User).contains("相対パス"));
    plugin(
        d,
        r#"{"id":"ok","name":"x","version":"1","formats":[{"extensions":["png"],"kind":"image","thumbnail":{"command":["t","{input}","{output}"]}}]}"#,
        &[],
    );
    assert!(error(d, PluginSource::User).contains("もともと対応"));
    plugin(d, r#"{"id":"ok","name":"x","version":"1","native":"sheets"}"#, &[]);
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
    assert!(!list.plugins[0].enabled, "built-ins start as their manifest says");
    assert_eq!(list.problems.len(), 1, "a broken folder is listed as a problem");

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
        std::fs::read_dir(&user)?.flatten().all(|e| !e.file_name().to_string_lossy().starts_with(".install")),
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
    std::fs::write(dev.join("plugin.json"), r#"{"id":"stamp","name":"直した","version":"10","window":{"entry":"index.html"}}"#)?;
    registry.reload();
    assert_eq!(registry.get("stamp").unwrap().manifest.name, "直した");
    assert!(registry.list().problems.iter().any(|p| p.message.contains("同じ id")));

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
    let mut registry = PluginRegistry::load(&builtin, &dir.path().join("user"))?;
    let originals = dir.path().join("originals");
    std::fs::create_dir(&originals)?;
    image::RgbImage::new(4, 4).save(originals.join("plain.png"))?;
    image::RgbImage::new(6, 3).save_with_format(originals.join("shot.cr3"), image::ImageFormat::Png)?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    assert!(!cat.supports(&originals.join("shot.cr3")));
    assert!(cat.apply_plugin_formats(registry.formats()).await?, "a new format asks for a rescan");
    assert!(cat.supports(&originals.join("shot.CR3")));
    let handler = cat.format_handler(&originals.join("shot.cr3")).unwrap();
    assert_eq!(handler.plugin, "raw");
    cat.register(vec![originals.to_string_lossy().into()]).await?;
    let all = Filter::All { rules: vec![] };
    assert_eq!(cat.count(&all).await?, 2);
    let page = cat.search(SearchRequest::default()).await?;
    let shot = page.items.iter().find(|a| a.name == "shot.cr3").unwrap();
    assert_eq!((shot.width, shot.height), (6, 3), "size from the plugin's PNG");
    assert!(Path::new(shot.thumbnail.as_deref().unwrap()).exists());

    registry.set_enabled("raw", false)?;
    assert!(!cat.apply_plugin_formats(registry.formats()).await?);
    assert!(!cat.supports(&originals.join("shot.cr3")));
    let page = cat.search(SearchRequest::default()).await?;
    assert_eq!(page.items.len(), 1, "files of a plugin that is off are out of sight");
    registry.set_enabled("raw", true)?;
    assert!(cat.apply_plugin_formats(registry.formats()).await?);
    assert_eq!(cat.count(&all).await?, 2);
    Ok(())
}
