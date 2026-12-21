import type { PdfTextItem } from "./pdfParagraphs";

/** Keep text-layer characters where the PDF draws them.
 *
 * PDF.js lays out each text item as one transparent span in a generic font
 * (serif/sans-serif) and only stretches the whole span to the item's width.
 * When the PDF font has different relative advances, for example a
 * proportional Japanese font such as MS PMincho, characters inside the span
 * drift by up to half a character, and the selection highlight no longer
 * covers the characters the user dragged over.
 *
 * Our pdfjs-dist patch adds the PDF position of every UTF-16 unit of an item
 * (`charOffsets`). An item whose characters drift is divided into runs, and
 * each run gets a letter-spacing that puts its end where the PDF has it. The
 * span and its text stay the same, so search, copy, bookmarks and
 * double-click word selection keep working. */

export type TextRun = {
  /** UTF-16 index where the run ends (exclusive). */
  end: number;
  /** Letter-spacing in em for every character of the run. */
  spacing: number;
};

/** Allowed drift inside a run, as a fraction of the font height. */
const tolerance = 0.06;

/** Runs for one text item, or null when the browser font already agrees.
 * `measure` returns the width of a string in em of the text-layer font. */
export function textRuns(
  str: string,
  offsets: readonly number[] | undefined,
  length: number,
  fontHeight: number,
  measure: (text: string) => number,
): TextRun[] | null {
  if (!offsets || offsets.length !== str.length || str.length < 2) return null;
  if (!(length > 0) || !(fontHeight > 0)) return null;
  for (let i = 1; i < offsets.length; i++)
    if (!(offsets[i] >= offsets[i - 1])) return null;
  // Offsets are rounded to 0.01 in the worker.
  if (offsets[0] !== 0 || offsets[offsets.length - 1] > length + 0.05)
    return null;
  const total = measure(str);
  if (!(total > 0)) return null;
  // PDF.js stretches the span so `total` em covers `length` PDF units.
  const toPdf = length / total;

  // Browser position (PDF units, before letter-spacing) and character count
  // at every UTF-16 index; a surrogate pair moves both at its low half.
  const browser = [0];
  const characters = [0];
  for (let i = 0; i < str.length; i++) {
    if (isHighSurrogate(str.charCodeAt(i)) && i + 1 < str.length) {
      browser.push(browser[i]);
      characters.push(characters[i]);
      continue;
    }
    const unit = isLowSurrogate(str.charCodeAt(i))
      ? str.slice(i - 1, i + 1)
      : str[i];
    browser.push(browser[i] + measure(unit) * toPdf);
    characters.push(characters[i] + 1);
  }
  const pdf = (i: number) => (i < str.length ? offsets[i] : length);

  /** Whether one letter-spacing for [from, to) keeps every character in it
   * within the tolerance. */
  const fits = (from: number, to: number) => {
    const count = characters[to] - characters[from];
    const spacing =
      (pdf(to) - pdf(from) - (browser[to] - browser[from])) / count;
    for (let j = from + 1; j < to; j++) {
      const shifted =
        browser[j] -
        browser[from] +
        (characters[j] - characters[from]) * spacing;
      if (Math.abs(pdf(j) - pdf(from) - shifted) > tolerance * fontHeight)
        return false;
    }
    return true;
  };

  if (fits(0, str.length)) return null;
  const starts = [0];
  let start = 0;
  let end = 0;
  for (let to = 1; to <= str.length; to++) {
    if (to < str.length && isLowSurrogate(str.charCodeAt(to))) continue;
    if (end > start && !fits(start, to)) {
      starts.push(end);
      start = end;
    }
    end = to;
  }

  // Runs are laid out character by character (no kerning or punctuation
  // trimming, see pdf-reader.css), matching the per-character measurements.
  return starts.map((from, index) => {
    const end = starts[index + 1] ?? str.length;
    const missing = pdf(end) - pdf(from) - (browser[end] - browser[from]);
    const spacing = missing / toPdf / (characters[end] - characters[from]);
    return { end, spacing: Math.round(spacing * 10000) / 10000 };
  });
}

function isHighSurrogate(code: number) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number) {
  return code >= 0xdc00 && code <= 0xdfff;
}

type StreamedTextItem = {
  str: string;
  width: number;
  height: number;
  transform: number[];
  fontName: string;
  hasEOL?: boolean;
  charOffsets?: number[];
};

type TextChunk = {
  items: (StreamedTextItem | { type: string; id?: string; str?: undefined })[];
  styles: Record<string, { fontFamily: string; vertical?: boolean }>;
  lang?: string | null;
};

type PageProxy = {
  streamTextContent(params?: object): ReadableStream<TextChunk>;
};

/** Runs for each non-empty text item of a page, in text-layer order. */
const pageRuns = new WeakMap<object, (TextRun[] | null)[]>();
/** Position of each non-empty text item of a page, in text-layer order. */
const pageItems = new WeakMap<object, PdfTextItem[]>();
const wrapped = new WeakSet<object>();

/** Work out the runs while PDF.js streams a page's text content. */
export function collectPageTextRuns<T extends object>(page: T): T {
  if (wrapped.has(page)) return page;
  wrapped.add(page);
  const proxy = page as unknown as PageProxy;
  const stream = proxy.streamTextContent.bind(proxy);
  proxy.streamTextContent = (params) => {
    const options = params as
      | {
          includeMarkedContent?: boolean;
          disableNormalization?: boolean;
          readingScan?: boolean;
        }
      | undefined;
    if (
      options?.readingScan ||
      !options?.includeMarkedContent ||
      !options.disableNormalization
    )
      return stream(params);
    const styles: TextChunk["styles"] = {};
    const runs: (TextRun[] | null)[] = [];
    const items: PdfTextItem[] = [];
    const content: (string | undefined)[] = [];
    return stream(params).pipeThrough(
      new TransformStream<TextChunk, TextChunk>({
        transform(chunk, controller) {
          Object.assign(styles, chunk.styles);
          const measure = measurer(chunk.lang ?? "");
          for (const entry of extractItems(chunk, styles, content, items)) {
            const { item, style } = entry;
            const [, , c, d] = item.transform;
            runs.push(
              style
                ? textRuns(
                    item.str,
                    item.charOffsets,
                    style.vertical ? item.height : item.width,
                    Math.hypot(c, d),
                    (text) => measure(style.fontFamily, text),
                  )
                : null,
            );
          }
          controller.enqueue(chunk);
        },
        flush() {
          pageRuns.set(page, runs);
          pageItems.set(page, items);
        },
      }),
    );
  };
  return page;
}

function* extractItems(
  chunk: TextChunk,
  styles: TextChunk["styles"],
  content: (string | undefined)[],
  items: PdfTextItem[],
) {
  for (const item of chunk.items) {
    if (item.str === undefined) {
      if (item.type === "endMarkedContent") content.pop();
      else if (item.type.startsWith("beginMarkedContent"))
        content.push(item.id);
      continue;
    }
    if (!item.str) {
      const last = items.at(-1);
      if (item.hasEOL && last) last.eol = true;
      continue;
    }
    const style = styles[item.fontName];
    const ancestors = content.filter((id): id is string => !!id);
    items.push({
      str: item.str,
      transform: item.transform,
      width: item.width,
      height: item.height,
      fontName: item.fontName,
      vertical: !!style?.vertical,
      eol: !!item.hasEOL,
      offsets: item.charOffsets,
      content: ancestors.at(-1),
      ancestors,
    });
    yield { item, style };
  }
}

export async function readPdfTextItems(
  page: PageProxy,
): Promise<PdfTextItem[]> {
  const options = {
    includeMarkedContent: true,
    disableNormalization: true,
    readingScan: true,
  };
  const reader = page.streamTextContent(options).getReader();
  const styles: TextChunk["styles"] = {};
  const items: PdfTextItem[] = [];
  const content: (string | undefined)[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return items;
      Object.assign(styles, value.styles);
      for (const _item of extractItems(value, styles, content, items)) {
        // The scan collects layout without measuring text-layer fonts.
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** The text items of the page's last streamed text content. */
export function pdfPageTextItems(page: object) {
  return pageItems.get(page);
}

/** The text-layer span of every non-empty text item, in order. PDF.js takes
 * `role="presentation"` off a span that a link points to, but every one keeps
 * its `--font-height`. */
export function textLayerSpans(layer: HTMLElement) {
  return layer.querySelectorAll<HTMLElement>('span[style*="--font-height"]');
}

/** Apply the collected runs to a rendered text layer. Spans that PDF.js
 * rewrote for search highlights are left alone. */
export function applyPdfTextRuns(layer: HTMLElement, page: object) {
  const runs = pageRuns.get(page);
  if (!runs) return;
  const divs = textLayerSpans(layer);
  if (divs.length !== runs.length) return;
  divs.forEach((div, index) => {
    const itemRuns = runs[index];
    const text = div.firstChild;
    if (
      !itemRuns ||
      div.childNodes.length !== 1 ||
      !(text instanceof Text) ||
      itemRuns[itemRuns.length - 1].end !== text.data.length
    )
      return;
    const source = text.data;
    const parts: Node[] = [];
    let from = 0;
    for (const { end, spacing } of itemRuns) {
      const slice = source.slice(from, end);
      from = end;
      if (Math.abs(spacing) < 0.0005) {
        parts.push(document.createTextNode(slice));
        continue;
      }
      const run = document.createElement("span");
      run.className = "pdf-text-run";
      run.style.letterSpacing = `${spacing}em`;
      run.textContent = slice;
      parts.push(run);
    }
    div.replaceChildren(...parts);
    div.dataset.pdfRuns = "";
  });
}

const measurers = new Map<string, (family: string, text: string) => number>();

function measurer(lang: string) {
  let measure = measurers.get(lang);
  if (!measure) {
    measure = createMeasurer(lang);
    measurers.set(lang, measure);
  }
  return measure;
}

/** Text widths in em, measured the way PDF.js sizes text-layer spans. */
function createMeasurer(lang: string) {
  const canvas = document.createElement("canvas");
  canvas.lang = lang;
  canvas.style.cssText =
    "position:absolute;width:0;height:0;display:none;letter-spacing:normal;word-spacing:normal";
  document.body.append(canvas);
  const context = canvas.getContext("2d");
  const cache = new Map<string, number>();
  let family = "";
  return (fontFamily: string, text: string) => {
    if (!context) return text.length;
    const single = text.length <= 2;
    const key = `${fontFamily}\u0000${text}`;
    const cached = single ? cache.get(key) : undefined;
    if (cached !== undefined) return cached;
    if (family !== fontFamily) {
      context.font = `100px ${fontFamily}`;
      family = fontFamily;
    }
    const width = context.measureText(text).width / 100;
    if (single) cache.set(key, width);
    return width;
  };
}
