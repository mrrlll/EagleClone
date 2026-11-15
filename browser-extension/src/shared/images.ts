// Choosing which images a page offers, without touching the DOM, so the rules
// can be tested on their own.
import type { Found } from "./types";

const IMAGE_PATH =
  /\.(jpe?g|png|gif|webp|bmp|tiff?|svg|ico|psd|avif)(?:$|[?#])/i;

/** An absolute URL the collector can fetch, or null. */
export function absolute(raw: string | null | undefined, base: string) {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;
  if (/^data:image\//i.test(value)) return value;
  try {
    const url = new URL(value, base);
    return ["http:", "https:", "blob:"].includes(url.protocol)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** Whether the URL names an image file by its extension. */
export function looksLikeImage(url: string) {
  if (/^data:image\//i.test(url)) return true;
  try {
    return IMAGE_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export type Format = "jpg" | "png" | "gif" | "webp" | "svg" | "other";
export const formats: Format[] = ["jpg", "png", "gif", "webp", "svg", "other"];

export function formatOf(url: string): Format {
  const data = /^data:image\/([a-z+.-]+)/i.exec(url)?.[1]?.toLowerCase();
  let ext = data ?? "";
  if (!data) {
    try {
      ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
    } catch {}
  }
  if (ext === "jpeg" || ext === "jpg") return "jpg";
  if (ext === "svg+xml" || ext === "svg") return "svg";
  if (ext === "png" || ext === "gif" || ext === "webp") return ext;
  return "other";
}

/** Candidates of a `srcset`, each with its width (w) or density (x). */
export function parseSrcset(srcset: string, base: string) {
  const out: { url: string; size: number }[] = [];
  // URLs may contain commas (data URLs, CDN parameters), so split on
  // ", " followed by a new candidate rather than on every comma.
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [raw, descriptor = "1x"] = part.trim().split(/\s+/);
    const url = absolute(raw?.replace(/,$/, ""), base);
    if (!url) continue;
    const match = /^(\d+(?:\.\d+)?)([wx])$/i.exec(descriptor);
    const size = match
      ? Number(match[1]) * (match[2].toLowerCase() === "x" ? 1000 : 1)
      : 1000;
    out.push({ url, size });
  }
  return out;
}

export function largestFromSrcset(srcset: string | null, base: string) {
  if (!srcset) return null;
  const list = parseSrcset(srcset, base);
  list.sort((a, b) => b.size - a.size);
  return list[0]?.url ?? null;
}

/** Attributes lazy loaders and galleries use for the full-size image. */
export const originalAttributes = [
  "data-original",
  "data-full",
  "data-full-src",
  "data-large",
  "data-large-src",
  "data-hires",
  "data-zoom-src",
  "data-src",
  "data-lazy-src",
];

export type ImageFacts = {
  currentSrc: string;
  src: string;
  srcset: string | null;
  /** `srcset` of `<source>` elements in an enclosing `<picture>`. */
  sources: string[];
  attributes: Record<string, string>;
  /** `href` of an enclosing link. */
  link: string | null;
};

/**
 * The best (largest) version of an image: a link to an image file around it,
 * then a full-size attribute, then the largest `srcset` entry, then what is
 * shown.
 */
export function bestSource(image: ImageFacts, base: string) {
  const link = absolute(image.link, base);
  if (link && looksLikeImage(link)) return link;
  const shown = absolute(image.currentSrc || image.src, base);
  for (const name of originalAttributes) {
    const value = absolute(image.attributes[name], base);
    // A lazy loader's attribute that only repeats what is shown says nothing.
    if (value && value !== shown) return value;
  }
  const candidates = [image.srcset, ...image.sources]
    .flatMap((s) => (s ? parseSrcset(s, base) : []))
    .sort((a, b) => b.size - a.size);
  if (candidates[0]) return candidates[0].url;
  return shown;
}

/** URLs inside a computed `background-image`. */
export function backgroundUrls(css: string, base: string) {
  const out: string[] = [];
  for (const match of css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)) {
    const url = absolute(match[2], base);
    if (url) out.push(url);
  }
  return out;
}

/** Keeps the first of each URL, preferring a known size. */
export function dedupe(list: Found[]): Found[] {
  const seen = new Map<string, Found>();
  for (const item of list) {
    const previous = seen.get(item.url);
    if (!previous) seen.set(item.url, item);
    else if (!previous.width && item.width) seen.set(item.url, item);
  }
  return [...seen.values()];
}

export type BatchFilter = {
  minWidth: number;
  minHeight: number;
  formats: Set<Format>;
};

/** An image whose size is not known yet (0 × 0) is kept until it loads. */
export function passes(item: Found, filter: BatchFilter) {
  if (!filter.formats.has(formatOf(item.url))) return false;
  if (!item.width && !item.height) return true;
  return item.width >= filter.minWidth && item.height >= filter.minHeight;
}
