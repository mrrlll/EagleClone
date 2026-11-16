//! File work plugins may ask for (`files.write`): rendering an SVG into a
//! PNG next to it. Changing a file's text goes through `text_files`.
use crate::Catalog;
use anyhow::{ensure, Context, Result};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

const MAX_SVG: u64 = 16 * 1024 * 1024;
/// The longest edge and the most pixels of an exported image.
const MAX_EDGE: f32 = 16384.0;
const MAX_PIXELS: f32 = 128.0 * 1024.0 * 1024.0;

fn is_svg(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"))
}

/// Every installed font, so text comes out as in a browser (loaded once).
fn system_fonts() -> Arc<resvg::usvg::fontdb::Database> {
    static FONTS: OnceLock<Arc<resvg::usvg::fontdb::Database>> = OnceLock::new();
    FONTS
        .get_or_init(|| {
            let mut db = resvg::usvg::fontdb::Database::new();
            db.load_system_fonts();
            Arc::new(db)
        })
        .clone()
}

/// `<stem><suffix>.png` in `dir`, or `<stem><suffix> (2).png` and so on when
/// that name is taken.
pub fn free_name(dir: &Path, stem: &str, suffix: &str) -> PathBuf {
    let first = dir.join(format!("{stem}{suffix}.png"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|n| dir.join(format!("{stem}{suffix} ({n}).png")))
        .find(|p| !p.exists())
        .expect("an unused name")
}

/// Draws the SVG at `source` `scale` times its own size into a new PNG at
/// `target` (never over an existing file). Returns the PNG's size.
pub fn render_svg_png(source: &Path, target: &Path, scale: f32) -> Result<(u32, u32)> {
    ensure!(
        scale.is_finite() && (0.1..=16.0).contains(&scale),
        "倍率は 0.1〜16 の範囲で指定してください"
    );
    let file = std::fs::File::open(source).context("SVG を開けません")?;
    ensure!(file.metadata()?.len() <= MAX_SVG, "SVGが大きすぎます");
    let mut bytes = vec![];
    file.take(MAX_SVG + 1).read_to_end(&mut bytes)?;
    let mut options = resvg::usvg::Options {
        fontdb: system_fonts(),
        ..Default::default()
    };
    // Images linked from the file stay out, as in the thumbnails.
    options.image_href_resolver.resolve_string = Box::new(|_, _| None);
    let tree = resvg::usvg::Tree::from_data(&bytes, &options).context("SVG を読み取れません")?;
    let size = tree.size();
    let (width, height) = (
        (size.width() * scale).ceil().max(1.0),
        (size.height() * scale).ceil().max(1.0),
    );
    ensure!(
        width <= MAX_EDGE && height <= MAX_EDGE && width * height <= MAX_PIXELS,
        "書き出す画像が大きすぎます（{width}×{height}）。倍率を下げてください"
    );
    let mut pixmap = resvg::tiny_skia::Pixmap::new(width as u32, height as u32)
        .context("描画領域を確保できません")?;
    resvg::render(
        &tree,
        resvg::tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let png = pixmap.encode_png().context("PNG にできません")?;
    // create_new: a file that appeared meanwhile is never overwritten.
    use std::io::Write;
    let mut out = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .context("書き出し先のファイルを作れません")?;
    if let Err(error) = out.write_all(&png).and_then(|_| out.sync_all()) {
        drop(out);
        let _ = std::fs::remove_file(target);
        return Err(anyhow::Error::new(error).context("書き出せませんでした"));
    }
    Ok((width as u32, height as u32))
}

impl Catalog {
    /// Renders a registered SVG into a PNG next to it, named
    /// `<name>.png` (`<name>@2x.png` at another scale). Returns its path; the
    /// caller registers it.
    pub async fn export_svg_png(&self, id: &str, scale: f32) -> Result<PathBuf> {
        let source = {
            let _guard = self.mutation_gate.read().await;
            self.validated_source(id).await?
        };
        ensure!(is_svg(&source), "SVG ファイルではありません");
        let dir = source
            .parent()
            .context("フォルダがありません")?
            .to_path_buf();
        let stem = source
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let suffix = if (scale - 1.0).abs() < f32::EPSILON {
            String::new()
        } else {
            format!(
                "@{}x",
                format!("{scale:.2}")
                    .trim_end_matches('0')
                    .trim_end_matches('.')
            )
        };
        tokio::task::spawn_blocking(move || -> Result<PathBuf> {
            let target = free_name(&dir, &stem, &suffix);
            render_svg_png(&source, &target, scale)?;
            Ok(target)
        })
        .await?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_at_the_scale_without_overwriting() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let svg = dir.path().join("図.svg");
        std::fs::write(
            &svg,
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#e5484d"/></svg>"##,
        )?;
        let first = free_name(dir.path(), "図", "@2x");
        assert_eq!(render_svg_png(&svg, &first, 2.0)?, (80, 60));
        let png = image::open(&first)?.to_rgba8();
        assert_eq!(png.dimensions(), (80, 60));
        assert_eq!(png.get_pixel(40, 30).0, [0xe5, 0x48, 0x4d, 0xff]);
        // The name is taken now: the next one gets a number, and an existing
        // file is never written over.
        let second = free_name(dir.path(), "図", "@2x");
        assert_eq!(second.file_name().unwrap(), "図@2x (2).png");
        assert!(render_svg_png(&svg, &first, 1.0).is_err());
        assert!(render_svg_png(&svg, &second, 100.0).is_err());
        assert!(!second.exists());
        Ok(())
    }
}
