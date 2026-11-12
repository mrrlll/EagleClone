// One-off migration: replaces hard-coded greys and blues in the pre-redesign
// stylesheets with design tokens, chosen by what the declaration paints
// (text, border or background) and how light the colour is. Semantic colours
// (reds, yellows, greens) and translucent overlays are left alone.
//
// Usage: node scripts/normalize-colors.mjs src/style.css src/library-theme.css
import { readFileSync, writeFileSync } from "node:fs";

function hsl(hex) {
  const n =
    hex.length === 4
      ? [...hex.slice(1)].map((c) => parseInt(c + c, 16))
      : [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [r, g, b] = n.map((v) => v / 255);
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    l = (max + min) / 2,
    d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h =
    60 *
    (max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return { h: (h + 360) % 360, s, l };
}

function token(property, hex) {
  const { h, s, l } = hsl(hex);
  const bluish = h >= 190 && h <= 250;
  if (s > 0.3 && !bluish) return null; // red, yellow, green: keeps its meaning
  if (bluish && s > 0.45 && l > 0.3 && l < 0.8)
    return l > 0.62 ? "--accent-hover" : "--accent";
  if (bluish && s > 0.45 && l <= 0.3) return "--selection-bg";
  if (/^(color|fill|stroke|caret-color|accent-color)$/.test(property))
    return l > 0.8
      ? "--fg"
      : l > 0.66
        ? "--fg-secondary"
        : l > 0.48
          ? "--fg-muted"
          : "--fg-faint";
  if (/border|outline|shadow|^--page-border$/.test(property))
    return l < 0.2 ? "--border-subtle" : l < 0.26 ? "--border" : "--border-strong";
  if (l > 0.45) return null; // a light fill is deliberate (thumb, badge)
  return l < 0.085
    ? "--bg-input"
    : l < 0.112
      ? "--bg-app"
      : l < 0.15
        ? "--bg-sidebar"
        : l < 0.2
          ? "--bg-control"
          : "--bg-control-hover";
}

for (const path of process.argv.slice(2)) {
  let property = "";
  let replaced = 0;
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .map((line) => {
      const declared = line.match(/^\s*(--[\w-]+|[a-z-]+)\s*:/);
      if (declared) property = declared[1];
      if (/^\s*--(?!page-border)/.test(line)) return line; // token definitions
      return line.replace(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b(?![0-9a-fA-F])/g, (hex) => {
        const name = token(property, hex.toLowerCase());
        if (!name) return hex;
        replaced++;
        return `var(${name})`;
      });
    });
  writeFileSync(path, lines.join("\n"));
  console.log(`${path}: ${replaced} colours replaced`);
}
