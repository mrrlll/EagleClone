import type { EventBus } from "pdfjs-dist/web/pdf_viewer.mjs";
import { notify } from "../../app/useNotifications";
import type { PdfTextAnchor } from "../../generated/PdfTextAnchor";
import { findPdfText } from "./pdfBookmarkText";

const highlightName = "pdf-bookmark";
const highlight = new Highlight();

export function highlightPdfBookmark(
  bus: EventBus,
  scroll: HTMLElement,
  anchors: PdfTextAnchor[],
) {
  const controller = new AbortController();
  const registry = CSS.highlights;
  const observer = new MutationObserver(schedule);
  const ranges: Range[] = [];
  let frame = 0;
  let revealed = false;
  let timeout = setTimeout(missing, 6000);

  function stop() {
    controller.abort();
    observer.disconnect();
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
    for (const range of ranges) highlight.delete(range);
    if (!highlight.size) registry.delete(highlightName);
  }
  function missing() {
    stop();
    notify("ブックマークのテキストが見つかりませんでした。");
  }
  function draw() {
    observer.disconnect();
    for (const range of ranges) highlight.delete(range);
    ranges.length = 0;
    let firstMatch: DOMRect | undefined;
    for (const anchor of anchors) {
      const layer = scroll.querySelector<HTMLElement>(
        `.page[data-page-number="${anchor.page}"] .textLayer`,
      );
      if (!layer || layer.hidden || !layer.querySelector(".endOfContent"))
        continue;
      const range = findPdfText(layer, anchor);
      if (!range && !revealed && anchor === anchors[0]) {
        missing();
        return;
      }
      observer.observe(layer, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      if (!range) continue;
      highlight.add(range);
      ranges.push(range);
      if (anchor === anchors[0]) firstMatch = range.getClientRects()[0];
    }
    if (ranges.length) registry.set(highlightName, highlight);
    if (revealed || !firstMatch) return;
    revealed = true;
    const viewport = scroll.getBoundingClientRect();
    const top =
      firstMatch.top < viewport.top || firstMatch.bottom > viewport.bottom
        ? firstMatch.top - viewport.top - viewport.height / 3
        : 0;
    const left =
      firstMatch.left < viewport.left || firstMatch.right > viewport.right
        ? firstMatch.left - viewport.left - viewport.width / 3
        : 0;
    if (top || left) scroll.scrollBy({ top, left, behavior: "instant" });
    clearTimeout(timeout);
    timeout = setTimeout(stop, 4500);
  }
  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  }
  bus.on(
    "textlayerrendered",
    ({ pageNumber }: { pageNumber: number }) => {
      if (anchors.some(({ page }) => pageNumber === page)) schedule();
    },
    { signal: controller.signal },
  );
  schedule();
  return stop;
}
