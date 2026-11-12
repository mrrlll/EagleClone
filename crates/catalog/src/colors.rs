use anyhow::{ensure, Result};

pub fn rgb_lab(rgb: [u8; 3]) -> [f64; 3] {
    let [r, g, b] = rgb.map(|v| {
        let s = f64::from(v) / 255.0;
        if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    });
    let f = |v: f64| {
        if v > 0.008856 {
            v.cbrt()
        } else {
            7.787 * v + 16.0 / 116.0
        }
    };
    let x = f((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047);
    let y = f(r * 0.2126729 + g * 0.7151522 + b * 0.0721750);
    let z = f((r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883);
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}
pub fn hex_lab(hex: &str) -> Result<[f64; 3]> {
    let s = hex.trim_start_matches('#');
    ensure!(
        s.len() == 6 && s.is_ascii(),
        "色は#RRGGBB形式で指定してください"
    );
    Ok(rgb_lab([
        u8::from_str_radix(&s[0..2], 16)?,
        u8::from_str_radix(&s[2..4], 16)?,
        u8::from_str_radix(&s[4..6], 16)?,
    ]))
}
pub fn dominant(path: &std::path::Path) -> Result<Vec<[f64; 3]>> {
    let img = image::open(path)?.thumbnail(64, 64).to_rgba8();
    let mut bins = std::collections::HashMap::<[u8; 3], u32>::new();
    for p in img.pixels().filter(|p| p[3] > 128) {
        *bins.entry([p[0] / 32, p[1] / 32, p[2] / 32]).or_default() += 1;
    }
    let mut bins: Vec<_> = bins.into_iter().collect();
    bins.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    Ok(bins
        .into_iter()
        .take(5)
        .map(|(rgb, _)| rgb_lab(rgb.map(|v| v * 32 + 16)))
        .collect())
}
