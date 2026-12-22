import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { invoke } from "../../ipc";
import selectionScript from "./pdfHtmlSelection.js?raw";
import preloadScript from "./pdfHtmlPreload.js?raw";
import type { PdfHtmlMode } from "./pdfHtmlMode";
import { joinLine } from "./joinWrappedLines";
import { tagParagraphs } from "./pdfParagraphCopy";
import {
  continuesPdfParagraph,
  frame,
  mappedPdfParagraphs,
  offsetAt,
  type SelectedPage,
} from "./pdfParagraphs";
import { readPdfTextItems, textRuns } from "./pdfTextRuns";

function escapeText(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Only the two fixed scripts are permitted by the document's CSP.
const selectionScriptHash = "LxAc8tEoTlZmIzqEeTiCbnvXfhFR/v3xZtJltfI/z3c=";
const preloadScriptHash = "hvqa+j76DZ1yxLDSFdsRD8vwITXJzGOadGK7nmhNxik=";

export function htmlHeader(name: string) {
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'sha256-${selectionScriptHash}' 'sha256-${preloadScriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(name)}</title>
<style>
body{margin:0;background:#e6e7e9;font:0/0 sans-serif;text-align:center}
article,section{display:inline-block;vertical-align:top}
article{width:100%;margin:8px 0}
section{container-type:inline-size;position:relative;overflow:hidden;max-width:100%;background:white;box-shadow:0 1px 5px #0003;text-align:left;white-space:pre}
img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;user-select:none}
p{display:contents}
span[data-angle]{position:absolute;left:var(--x);top:var(--y);font-size:var(--size);transform:rotate(var(--angle));transform-origin:0 0;width:max-content;height:1em;line-height:1;color:transparent;cursor:text;font-kerning:none;font-variant-ligatures:none;text-spacing-trim:space-all}
span[data-angle] span{position:relative;vertical-align:top;line-height:1}
span::selection{background:rgba(44,126,246,.35);color:transparent}
@media print{body{background:white}article{display:block;margin:0;break-after:page}article:last-child{break-after:auto}section{box-shadow:none}}
</style>
<script>${selectionScript.replaceAll("\r\n", "\n")}</script>
<script>${preloadScript.replaceAll("\r\n", "\n")}</script></head><body>`;
}

type Paragraph = ReturnType<typeof mappedPdfParagraphs>[number];
type Layout = { source: SelectedPage; paragraphs: Paragraph[] };

async function pageLayout(page: PDFPageProxy): Promise<Layout> {
  const [items, paragraphs] = await Promise.all([
    readPdfTextItems(page),
    tagParagraphs(page),
  ]);
  const source: SelectedPage = {
    items,
    paragraphs,
    selected: new Map(items.map((item, i) => [i, [0, item.str.length]])),
  };
  return { source, paragraphs: mappedPdfParagraphs(source) };
}

// Look ahead before writing the last glyph: a hyphen may disappear when the
// next page starts with the rest of the word.
export function pageSeparator(current: Layout, next: Layout) {
  const last = current.paragraphs.at(-1);
  const first = next.paragraphs[0];
  if (!last || !first || !continuesPdfParagraph(current.source, next.source))
    return "\n";
  const joined = joinLine(last.text, first.text);
  const gap = joined.length - last.text.length - first.text.length;
  if (gap < 0) {
    last.text = last.text.slice(0, -1);
    last.glyphs.pop();
  }
  return gap > 0 ? " " : "";
}

type Viewport = ReturnType<PDFPageProxy["getViewport"]>;
const rounded = (n: number) => Math.round(n * 100000) / 100000;

function textLayer(
  { source, paragraphs }: Layout,
  viewport: Viewport,
  normalize: (text: string) => string,
) {
  const metrics = document.createElement("canvas").getContext("2d");
  if (!metrics) throw new Error("文字の位置を計算できません。");
  metrics.font = "100px sans-serif";
  metrics.fontKerning = "none";
  const measure = (text: string) => metrics.measureText(text).width / 100;
  const [a, b, c, d] = viewport.transform;
  const scale = Math.hypot(a, b);
  const unit = (px: number) => `${rounded((100 * px) / viewport.width)}cqw`;

  function runsForItem(index: number, from: number, text: string) {
    const item = source.items[index];
    const { length, size } = frame(item);
    const [u, v, , , x, y] = item.transform;
    const [left, top] = viewport.convertToViewportPoint(x, y);
    const angle =
      Math.atan2(b * u + d * v, a * u + c * v) +
      (item.vertical ? Math.PI / 2 : 0);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const offset = (i: number) => offsetAt(item, length, from + i);
    const offsets = item.offsets
      ?.slice(from, from + text.length)
      .map((n) => n - offset(0));
    const runs = textRuns(
      text,
      offsets,
      offset(text.length) - offset(0),
      size,
      measure,
    );
    let start = 0;
    return (runs ?? [{ end: text.length }]).map(({ end }) => {
      const part = normalize(text.slice(start, end));
      const inline = offset(start) * scale;
      const width = (offset(end) - offset(start)) * scale;
      const fontSize = size * scale;
      const ascent = fontSize * (item.vertical ? 0.5 : 0.85);
      start = end;
      return {
        text: part,
        x: left + inline * cos + ascent * sin,
        y: top + inline * sin - ascent * cos,
        angle,
        fontSize,
        font: item.fontName,
        vertical: item.vertical,
        width,
      };
    });
  }

  // One positioned box per printed line. Letter-spacing on inline fragments
  // adjusts their advances without creating boundaries in a word.
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  function renderLine({ text, glyphs }: Paragraph, start: number, end: number) {
    let origin: ReturnType<typeof runsForItem>[number] | undefined;
    let advance = 0;
    let simple = true;
    const fragments: { full: string; plain?: string }[] = [];
    for (let i = start; i < end; ) {
      const glyph = glyphs[i];
      if (!glyph) {
        const space = text[i++];
        fragments.push({ full: escapeText(space) });
        if (origin) advance += measure(space) * origin.fontSize;
        continue;
      }
      let next = i + 1;
      while (
        next < end &&
        glyphs[next]?.item === glyph.item &&
        glyphs[next]?.offset === glyph.offset + next - i
      )
        next++;
      for (const run of runsForItem(
        glyph.item,
        glyph.offset,
        text.slice(i, next),
      )) {
        if (!run.text) continue;
        origin ??= run;
        // Merging text nodes can change shaping across fragment boundaries.
        // Keep the original boxes for vertical, mixed-font and complex lines.
        simple &&=
          run.angle === 0 &&
          !run.vertical &&
          run.font === origin.font &&
          run.fontSize === origin.fontSize &&
          /^[\u0020-\u007e\u3000-\u30ff\u3400-\u9fff]+$/u.test(run.text) &&
          !/[\u3099\u309a]/u.test(run.text);
        const cos = Math.cos(origin.angle);
        const sin = Math.sin(origin.angle);
        const x = run.x - origin.x;
        const y = run.y - origin.y;
        const inline = x * cos + y * sin;
        const across = y * cos - x * sin;
        const measured = measure(run.text) * run.fontSize;
        const characters = Array.from(graphemes.segment(run.text)).length;
        const spacing = (run.width - measured) / characters;
        const text = escapeText(run.text);
        const letter = unit(spacing);
        const margin = unit(inline - advance);
        const top = unit(across);
        fragments.push({
          full: `<span style="font-size:${unit(run.fontSize)};letter-spacing:${letter};margin-inline-start:${margin};top:${top}">${text}</span>`,
          plain: [letter, margin, top].every((value) => value === "0cqw")
            ? text
            : undefined,
        });
        advance = inline + run.width;
      }
      i = next;
    }
    const html = fragments
      .map(({ full, plain }) => (simple ? (plain ?? full) : full))
      .join("");
    if (!origin) return html;
    const angle = rounded(origin.angle);
    const style = simple
      ? `left:${unit(origin.x)};top:${unit(origin.y)};font-size:${unit(origin.fontSize)}`
      : `--x:${unit(origin.x)};--y:${unit(origin.y)};--size:${unit(origin.fontSize)};--angle:${angle}rad`;
    return `<span data-angle="${angle}" style="${style}">${html}</span>`;
  }

  return paragraphs
    .map((paragraph) => {
      const { text, glyphs, lineStarts } = paragraph;
      const lines = lineStarts.map((start, index) => {
        const next = lineStarts[index + 1] ?? text.length;
        let end = next;
        // Leave the separator in DOM reading order outside the positioned line.
        while (end > start && !glyphs[end - 1]) end--;
        return (
          renderLine(paragraph, start, end) + escapeText(text.slice(end, next))
        );
      });
      return `<p>${lines.join("")}</p>`;
    })
    .join("\n");
}

export function untilAborted<T>(signal: AbortSignal, start: () => Promise<T>) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return start();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

async function renderPage(
  page: PDFPageProxy,
  rotation: number,
  signal: AbortSignal,
) {
  const viewport = page.getViewport({
    scale: 4 / 3,
    rotation: (page.rotate + rotation + 360) % 360,
  });
  const { width, height } = viewport;
  // Two pixels per CSS pixel for ordinary pages, bounded for oversized sheets.
  const scale = Math.min(
    2,
    8192 / Math.max(width, height),
    Math.sqrt(8_000_000 / (width * height)),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const task = page.render({
    canvas,
    viewport,
    transform: [canvas.width / width, 0, 0, canvas.height / height, 0, 0],
  });
  const cancel = () => task.cancel();
  signal.addEventListener("abort", cancel);
  try {
    await task.promise;
    signal.throwIfAborted();
    const image = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error("ページを画像に変換できません。"));
        resolve(blob);
      }, "image/png");
    });
    return { image, viewport };
  } finally {
    signal.removeEventListener("abort", cancel);
    canvas.width = canvas.height = 0;
  }
}

export async function exportPdfHtml(
  pdf: PDFDocumentProxy,
  asset: { id: string; name: string },
  rotation: number,
  caller: AbortSignal,
  progress: (page: number | null) => void,
  isCached: (page: number) => boolean,
  mode: PdfHtmlMode,
) {
  const failure = new AbortController();
  const signal = AbortSignal.any([caller, failure.signal]);
  const id = await invoke("begin_pdf_html_export", { assetId: asset.id });
  if (!id) return null;
  const write = async (html: string) => {
    // Bound individual webview messages, including for photo-heavy pages.
    for (let start = 0; start < html.length; ) {
      signal.throwIfAborted();
      let end = Math.min(start + 1024 * 1024, html.length);
      if (end < html.length && /[\uD800-\uDBFF]/.test(html[end - 1])) end--;
      const chunk = html.slice(start, end);
      await untilAborted(signal, () =>
        invoke("append_pdf_html", { id, chunk }),
      );
      start = end;
    }
  };
  const uploadImage = async (page: number, image: Blob) => {
    for (let start = 0; start < image.size; ) {
      const end = Math.min(start + 1024 * 1024, image.size);
      const bytes = await untilAborted(signal, () =>
        image.slice(start, end).arrayBuffer(),
      );
      await untilAborted(signal, () =>
        invoke("append_pdf_html_image", bytes, {
          headers: {
            "x-pdf-export-id": id,
            "x-pdf-page": String(page),
            "x-pdf-image": end === image.size ? mode : "chunk",
          },
        }),
      );
      start = end;
    }
  };
  let complete = false;
  let written = Promise.resolve();
  try {
    await write(htmlHeader(asset.name));
    const { normalizeUnicode } = await import("pdfjs-dist");
    let layout: Layout | undefined;
    let before = "";
    progress(1);
    for (let n = 1; n <= pdf.numPages; n++) {
      signal.throwIfAborted();
      await untilAborted(signal, () =>
        invoke("reserve_pdf_html_page", { id, page: n }),
      );
      const page = await untilAborted(signal, () => pdf.getPage(n));
      layout ??= await untilAborted(signal, () => pageLayout(page));
      const next =
        n < pdf.numPages
          ? await untilAborted(signal, async () =>
              pageLayout(await pdf.getPage(n + 1)),
            )
          : undefined;
      const separator =
        next?.paragraphs.length && layout.paragraphs.length
          ? pageSeparator(layout, next)
          : "\n";
      signal.throwIfAborted();
      const { image, viewport } = await renderPage(
        page,
        rotation,
        signal,
      ).finally(() => {
        // Release the canvas before freeing the reservation on cancellation.
        if (!isCached(n)) page.cleanup();
      });
      signal.throwIfAborted();
      const { width, height } = viewport;
      const body = textLayer(layout, viewport, normalizeUnicode);
      const start = `<article aria-label="${n}ページ"><section style="width:${rounded(width)}px;aspect-ratio:${width}/${height}"><img alt="" loading="lazy" src="`;
      const end = `">${body ? before + body : ""}</section></article>`;
      if (body) before = separator;
      // Compression can finish out of order. The writer runs independently
      // so it can free reservations even while the producer is waiting.
      written = Promise.all([written, uploadImage(n, image)])
        .then(async () => {
          await write(start);
          await untilAborted(signal, () =>
            invoke("write_pdf_html_page", { id, page: n }),
          );
          await write(end);
          if (n < pdf.numPages) progress(n + 1);
        })
        .catch((error: unknown) => failure.abort(error));
      layout = next;
    }
    await written;
    await write("</body></html>");
    signal.throwIfAborted();
    progress(null);
    const path = await invoke("finish_pdf_html_export", { id, save: true });
    complete = true;
    return path;
  } finally {
    if (!complete)
      await invoke("finish_pdf_html_export", { id, save: false }).catch(
        () => {},
      );
  }
}
