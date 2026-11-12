use anyhow::{Context, Result};
use image::ImageDecoder;
use std::{
    fs::File,
    io::{BufReader, Read},
    path::Path,
};

pub fn thumbnail_file(source: File, svg: bool, target: &Path) -> Result<(i64, i64)> {
    raster_file(source, svg, target, Some(512))
}
pub fn raster(source: &Path, target: &Path, max_edge: Option<u32>) -> Result<(i64, i64)> {
    raster_file(
        File::open(source)?,
        source
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("svg")),
        target,
        max_edge,
    )
}
fn raster_file(
    source: File,
    svg: bool,
    target: &Path,
    max_edge: Option<u32>,
) -> Result<(i64, i64)> {
    let dimensions;
    let temporary = target.with_extension("partial.png");
    if svg {
        anyhow::ensure!(
            source.metadata()?.len() <= 16 * 1024 * 1024,
            "SVGが大きすぎます"
        );
        let mut options = resvg::usvg::Options::default();
        options.image_href_resolver.resolve_string = Box::new(|_, _| None);
        let mut bytes = vec![];
        source.take(16 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
        anyhow::ensure!(bytes.len() <= 16 * 1024 * 1024, "SVGが大きすぎます");
        let tree = resvg::usvg::Tree::from_data(&bytes, &options)?;
        let size = tree.size();
        dimensions = (size.width() as i64, size.height() as i64);
        let edge = max_edge.map(|e| e as f32).unwrap_or(f32::MAX);
        let scale = (edge / size.width()).min(edge / size.height()).min(1.0);
        anyhow::ensure!(
            size.width() * scale * size.height() * scale <= 64.0 * 1024.0 * 1024.0,
            "画像が大きすぎます。外部アプリで開いてください"
        );
        let mut pixmap = resvg::tiny_skia::Pixmap::new(
            (size.width() * scale).ceil().max(1.0) as u32,
            (size.height() * scale).ceil().max(1.0) as u32,
        )
        .context("SVGの描画領域を確保できません")?;
        resvg::render(
            &tree,
            resvg::tiny_skia::Transform::from_scale(scale, scale),
            &mut pixmap.as_mut(),
        );
        pixmap.save_png(&temporary)?;
    } else {
        let mut reader = image::ImageReader::new(BufReader::new(source)).with_guessed_format()?;
        let mut limits = image::Limits::default();
        limits.max_alloc = Some(256 * 1024 * 1024);
        reader.limits(limits);
        let mut decoder = reader.into_decoder()?;
        let orientation = decoder.orientation()?;
        let mut img = image::DynamicImage::from_decoder(decoder)?;
        img.apply_orientation(orientation);
        dimensions = (img.width() as i64, img.height() as i64);
        if let Some(edge) = max_edge {
            img.thumbnail(edge, edge).save(&temporary)?;
        } else {
            img.save(&temporary)?;
        }
    }
    std::fs::rename(temporary, target)?;
    Ok(dimensions)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thumbnail_uses_opened_object_even_after_rename_and_path_reuse() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("原本.png");
        let moved = dir.path().join("改名後.png");
        let target = dir.path().join("thumbnail.png");
        image::RgbImage::from_pixel(20, 30, image::Rgb([200, 10, 20])).save(&source)?;
        let opened = File::open(&source)?;
        std::fs::rename(&source, &moved)?;
        image::RgbImage::from_pixel(40, 50, image::Rgb([10, 20, 200])).save(&source)?;
        assert_eq!(thumbnail_file(opened, false, &target)?, (20, 30));
        assert_eq!(
            image::open(&target)?.to_rgb8().get_pixel(0, 0).0,
            [200, 10, 20]
        );
        assert_eq!(
            image::open(&source)?.to_rgb8().get_pixel(0, 0).0,
            [10, 20, 200]
        );
        assert!(moved.exists());
        Ok(())
    }
}

pub(crate) fn render_svg(svg:&str,options:&resvg::usvg::Options,target:&Path)->Result<()> {let tree=resvg::usvg::Tree::from_str(svg,options)?;let mut pixmap=resvg::tiny_skia::Pixmap::new(512,512).context("描画領域を確保できません")?;resvg::render(&tree,resvg::tiny_skia::Transform::identity(),&mut pixmap.as_mut());let temporary=target.with_extension("partial.png");pixmap.save_png(&temporary)?;std::fs::rename(temporary,target)?;Ok(())}
