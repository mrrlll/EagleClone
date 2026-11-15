// Geometry for screenshots taken a viewport at a time and stitched together.
import type { PageMetrics, Region } from "./types";

/** Canvas limits (Chrome) and a memory budget for one stitched image. */
export const MAX_SIDE = 16384;
export const MAX_PIXELS = 120_000_000;

/**
 * The part of `region` that can be captured: inside the page, no wider than
 * the viewport, and small enough for one canvas at `scale` device pixels per
 * CSS pixel. `clipped` says whether anything was cut off.
 */
export function fit(region: Region, page: PageMetrics, scale: number) {
  const x = Math.max(0, Math.min(region.x, page.width));
  const y = Math.max(0, Math.min(region.y, page.height));
  let width = Math.min(region.x + region.width, page.width) - x;
  let height = Math.min(region.y + region.height, page.height) - y;
  // Only vertical scrolling is stitched, so keep to what one view shows.
  const left = Math.max(x, page.scrollX);
  const right = Math.min(x + width, page.scrollX + page.viewportWidth);
  width = Math.max(0, right - left);
  const maxHeight = Math.floor(
    Math.min(MAX_SIDE / scale, MAX_PIXELS / Math.max(1, width * scale * scale)),
  );
  const clipped =
    width < region.width - 1 ||
    height > maxHeight ||
    height < region.height - 1;
  height = Math.max(0, Math.min(height, maxHeight));
  return { region: { x: left, y, width, height }, clipped };
}

/** Where to scroll for each capture, top to bottom. */
export function stops(region: Region, page: PageMetrics) {
  const out: number[] = [];
  const last = Math.max(0, page.height - page.viewportHeight);
  const end = region.y + region.height;
  for (let top = region.y; ; top += page.viewportHeight) {
    const stop = Math.min(Math.max(0, top), last);
    out.push(stop);
    if (stop === last || stop + page.viewportHeight >= end) break;
  }
  return out;
}

/**
 * What to copy from one capture: the source rectangle in the captured image
 * and where it goes in the result, both in device pixels. Null when this
 * capture shows nothing of the region.
 */
export function piece(
  region: Region,
  scroll: { x: number; y: number },
  viewport: { width: number; height: number },
  scale: number,
) {
  const top = Math.max(region.y, scroll.y);
  const bottom = Math.min(region.y + region.height, scroll.y + viewport.height);
  if (bottom <= top) return null;
  const left = Math.max(region.x, scroll.x);
  const right = Math.min(region.x + region.width, scroll.x + viewport.width);
  if (right <= left) return null;
  const round = Math.round;
  return {
    sx: round((left - scroll.x) * scale),
    sy: round((top - scroll.y) * scale),
    sw: round((right - left) * scale),
    sh: round((bottom - top) * scale),
    dx: round((left - region.x) * scale),
    dy: round((top - region.y) * scale),
  };
}
