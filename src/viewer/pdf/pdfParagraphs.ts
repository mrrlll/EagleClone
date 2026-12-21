/** Copy selected PDF text with the paragraph breaks and without the wraps.
 *
 * The selection is put back into lines from the positions PDF.js gives every
 * text item (transform, width, height, font). Between two lines the break is
 * kept when the PDF looks like a new paragraph starts:
 * - the tags (structure tree) put the lines in different paragraphs; when the
 *   PDF is tagged this decides alone,
 * - the first line stops clearly before the right edge of its block of text
 *   (the next line's first word would have fitted),
 * - the next line is indented, starts with an opening bracket, a bullet or a
 *   full-width space, sits further below than the usual line spacing, or uses
 *   another font size or font (headings),
 * - either line has a wide gap inside (table rows, label: value fields).
 * Ruby (small characters over the text) is left out.
 * Edges and line spacing come from the lines of the same block (column), so
 * two-column pages and text beside a picture are measured on their own.
 * When in doubt the break is kept: joining too much is worse than too little.
 * Lines that do wrap are joined by `joinLine`. Vertical text works the same
 * way, turned by a quarter. */
import { joinLine, tidyLine, wide } from "./joinWrappedLines";

export type PdfTextItem = {
  str: string;
  /** PDF.js text item transform (PDF user space). */
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  vertical: boolean;
  /** PDF.js ends a line after this item. */
  eol: boolean;
  /** PDF position of every UTF-16 unit from the item's start (our patch). */
  offsets?: number[];
  /** Id of the innermost marked content around the item (`p12R_mc3`). */
  content?: string;
  ancestors?: string[];
};

export type SelectedPage = {
  /** Every non-empty text item of the page, in text-layer order. */
  items: PdfTextItem[];
  /** Selected UTF-16 range [from, to) of each selected item, by index. */
  selected: Map<number, [number, number]>;
  /** Paragraph of each marked-content id, from the PDF's tags. */
  paragraphs?: Map<string, number>;
  /** New copy: skip only independently confirmed ruby items. */
  ruby?: ReadonlySet<number>;
};

type Line = {
  items: number[];
  text: string;
  /** Inline extent of the printed characters (PDF units). */
  start: number;
  end: number;
  /** Across the lines: grows from one line to the next. */
  position: number;
  size: number;
  /** Font and size of the first and the last printed item: a heading
   * changes them where the lines meet, a run of emphasis that wraps does
   * not. */
  head: Face;
  tail: Face;
  direction: string;
  block: number;
  /** Widest gap between two printed items of the line (table columns). */
  spread: number;
};

type Face = { font: string; size: number };

type Frame = {
  start: number;
  length: number;
  position: number;
  size: number;
  direction: string;
};

export function frame(item: PdfTextItem): Frame {
  const [a, b, c, d, e, f] = item.transform;
  const scale = Math.hypot(a, b) || 1;
  let ux = a / scale;
  let uy = b / scale;
  // Vertical text runs down the page and its lines go to the left.
  if (item.vertical) [ux, uy] = [uy, -ux];
  return {
    start: e * ux + f * uy,
    length: Math.max(0, item.vertical ? item.height : item.width),
    position: e * uy - f * ux,
    size: Math.hypot(c, d) || scale,
    direction: `${Math.round(ux * 50)},${Math.round(uy * 50)}`,
  };
}

const blank = (text: string) => !text.trim();

/** Group a page's items into printed lines. */
export function rawPdfLines(
  items: PdfTextItem[],
  ruby?: ReadonlySet<number>,
): Line[] {
  const lines: Line[] = [];
  let line: Line | undefined;
  items.forEach((item, index) => {
    if (ruby?.has(index)) return;
    const g = frame(item);
    const empty = !Number.isFinite(line?.start);
    const size = Math.max(g.size, line?.size ?? 0);
    const sameLine =
      line &&
      !items[index - 1]?.eol &&
      g.direction === line.direction &&
      Math.abs(g.position - line.position) <= 0.5 * size &&
      (empty ||
        blank(item.str) ||
        (g.start > line.end - size && g.start < line.end + 3 * size));
    if (!line || !sameLine) {
      line = {
        items: [],
        text: "",
        start: NaN,
        end: NaN,
        position: g.position,
        size: g.size,
        head: { font: item.fontName, size: g.size },
        tail: { font: item.fontName, size: g.size },
        direction: g.direction,
        block: lines.length,
        spread: 0,
      };
      lines.push(line);
    }
    line.items.push(index);
    line.text += item.vertical ? horizontalForms(item.str) : item.str;
    if (blank(item.str)) return;
    const face = { font: item.fontName, size: g.size };
    // Leading or trailing spaces inside the item do not print.
    const lead = item.str.length - item.str.trimStart().length;
    const trail = item.str.trimEnd().length;
    const from = g.start + offsetAt(item, g.length, lead);
    const to = g.start + offsetAt(item, g.length, trail);
    if (!Number.isFinite(line.start)) {
      line.start = from;
      line.end = to;
      line.size = g.size;
      line.position = g.position;
      line.head = face;
    } else {
      line.spread = Math.max(line.spread, from - line.end);
      line.start = Math.min(line.start, from);
      line.end = Math.max(line.end, to);
      line.size = Math.max(line.size, g.size);
    }
    line.tail = face;
  });
  return lines.filter((line) => Number.isFinite(line.start));
}

function buildLines(items: PdfTextItem[], ruby?: ReadonlySet<number>) {
  const lines = rawPdfLines(items, ruby);
  return joinBaseLines(ruby ? lines : withoutRuby(lines));
}

const overlaps = (a: Line, b: Line) =>
  Math.min(a.end, b.end) - Math.max(a.start, b.start) > 0;

/** Leave out ruby: small lines just before (above, or right of vertical
 * text) a line of larger characters they overlap. */
function withoutRuby(lines: Line[]) {
  const ruby = new Set<Line>();
  lines.forEach((line, i) => {
    for (let j = Math.max(0, i - 6); j < Math.min(lines.length, i + 7); j++) {
      const base = lines[j];
      const step = base.position - line.position;
      if (
        base.direction === line.direction &&
        base.size >= 1.4 * line.size &&
        step > 0 &&
        step <= 1.3 * base.size &&
        overlaps(base, line)
      ) {
        ruby.add(line);
        return;
      }
    }
  });
  // A page (or selection) of nothing but small text keeps it.
  return ruby.size === lines.length
    ? lines
    : lines.filter((line) => !ruby.has(line));
}

/** Put back together a line that ruby items had cut into pieces. */
function joinBaseLines(lines: Line[]) {
  const out: Line[] = [];
  for (const line of lines) {
    const last = out.at(-1);
    if (
      last &&
      last.direction === line.direction &&
      Math.abs(last.position - line.position) <= 0.2 * line.size &&
      Math.abs(last.size - line.size) <= 0.1 * line.size &&
      line.start > last.end - 0.5 * line.size &&
      line.start < last.end + 1.5 * line.size
    ) {
      last.spread = Math.max(last.spread, line.spread, line.start - last.end);
      last.items.push(...line.items);
      last.text += line.text;
      last.tail = line.tail;
      last.end = Math.max(last.end, line.end);
      continue;
    }
    out.push(line);
  }
  return out;
}

/** Distance from the item's start to UTF-16 index `index`. */
export function offsetAt(item: PdfTextItem, length: number, index: number) {
  if (index <= 0) return 0;
  if (index >= item.str.length) return length;
  const offsets = item.offsets;
  if (offsets?.length === item.str.length && Number.isFinite(offsets[index]))
    return offsets[index];
  return (length * index) / item.str.length;
}

type Block = { lines: Line[]; spacing?: number };

/** Lines that follow each other in the same column form a block. A line
 * joins the nearest earlier line (in reading order) that it overlaps and
 * sits a little below, so columns printed line by line still split. */
function buildBlocks(lines: Line[]): Block[] {
  const parent = lines.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  lines.forEach((line, i) => {
    for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
      const above = lines[j];
      const step = line.position - above.position;
      const size = Math.max(line.size, above.size);
      if (
        above.direction === line.direction &&
        step > 0.5 * size &&
        step <= 5 * size &&
        Math.min(above.end, line.end) - Math.max(above.start, line.start) > 0
      ) {
        parent[find(i)] = find(j);
        break;
      }
    }
  });
  const blocks = new Map<number, Block>();
  lines.forEach((line, i) => {
    const root = find(i);
    let block = blocks.get(root);
    if (!block) blocks.set(root, (block = { lines: [] }));
    line.block = root;
    block.lines.push(line);
  });
  for (const block of blocks.values()) {
    const steps = block.lines
      .slice(1)
      .map((line, i) => line.position - block.lines[i].position)
      .filter((step) => step > 0)
      .sort((a, b) => a - b);
    if (steps.length >= 2) block.spacing = steps[Math.floor(steps.length / 2)];
  }
  return [...blocks.values()];
}

// Characters that cannot start a line in Japanese, so they travel with the
// character before them when a line wraps.
const closing =
  /^[、。，．・：；？！ー」』）］｝〉》】〕”’ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ々…‥,.;:!?)\]}]/u;
// A paragraph, a quotation or a list item starts with these.
const opening =
  /^(?:[　「『（(【〈《［〔“"‘・•●○◎◆◇■□▲△▼▽※★☆→＊*]|\d{1,3}[.)．）](?:\s|$)|[（(]\d{1,3}[)）]|[①-⑳⑴-⒇❶-❿]|[-–—]\s)/u;

type Page = {
  lines: Line[];
  blocks: Map<number, Block>;
  source: SelectedPage;
};

function analyse(source: SelectedPage): Page {
  const lines = buildLines(source.items, source.ruby);
  const blocks = new Map<number, Block>();
  for (const block of buildBlocks(lines))
    blocks.set(block.lines[0].block, block);
  return { lines, blocks, source };
}

/** Where the line's text ends, leaving out punctuation that may hang past
 * the edge. */
function textEnd(page: Page, line: Line) {
  const trimmed = line.text.trimEnd();
  const tail = /[、。，．,.]+$/u.exec(trimmed)?.[0].length ?? 0;
  if (!tail || tail === trimmed.length) return line.end;
  const item = page.source.items[lastItemOf(page, line)];
  const g = frame(item);
  const local = item.str.trimEnd().length - tail;
  return local > 0 ? g.start + offsetAt(item, g.length, local) : line.end;
}

const ownEdges = new WeakMap<Block, number | null>();

/** Where at least two of the block's lines end, at its longest. */
function ownEdge(page: Page, block: Block) {
  let edge = ownEdges.get(block);
  if (edge === undefined) {
    const ends = block.lines
      .map((other) => textEnd(page, other))
      .sort((a, b) => b - a);
    edge =
      ends.length > 1 && ends[1] >= ends[0] - 0.5 * block.lines[0].size
        ? ends[0]
        : null;
    ownEdges.set(block, edge);
  }
  return edge;
}

function blockLeft(block: Block) {
  return Math.min(...block.lines.map((line) => line.start));
}

/** The right edge of the column a line is in: the furthest edge of the
 * page's blocks that start where its block starts. A block of short lines
 * (a list, dialogue) has no edge of its own. */
function rightEdge(page: Page, line: Line) {
  const block = page.blocks.get(line.block)!;
  const left = blockLeft(block);
  let edge: number | null = null;
  for (const other of page.blocks.values()) {
    if (
      other.lines[0].direction !== line.direction ||
      Math.abs(blockLeft(other) - left) > line.size
    )
      continue;
    const end = ownEdge(page, other);
    if (end !== null && end > left && (edge === null || end > edge)) edge = end;
  }
  return edge;
}

function leftEdge(page: Page, line: Line) {
  return blockLeft(page.blocks.get(line.block)!);
}

function lastItemOf(page: Page, line: Line) {
  const items = page.source.items;
  for (let i = line.items.length - 1; i >= 0; i--)
    if (!blank(items[line.items[i]].str)) return line.items[i];
  return line.items[line.items.length - 1];
}

/** Width of what has to move with the line's first character. */
function firstWordWidth(page: Page, line: Line) {
  const items = page.source.items;
  const index = line.items.find((i) => !blank(items[i].str));
  if (index === undefined) return 0;
  const item = items[index];
  const g = frame(item);
  const str = item.vertical ? horizontalForms(item.str) : item.str;
  const from = str.length - str.trimStart().length;
  let to = from + (str.codePointAt(from)! > 0xffff ? 2 : 1);
  if (wide.test(str[from])) {
    while (to < str.length && closing.test(str.slice(to))) to++;
  } else {
    while (to < str.length && !/\s/.test(str[to]) && !wide.test(str[to])) to++;
  }
  return offsetAt(item, g.length, to) - offsetAt(item, g.length, from);
}

/** Whether `line` ends before the block's edge with room for the next line's
 * first word. */
function stopsShort(page: Page, line: Line, next: Page, nextLine: Line) {
  // Lines beside a picture end together before the block's edge: a long
  // line that ends where the long line before or after it ends is full.
  const lines = page.blocks.get(line.block)!.lines;
  const index = lines.indexOf(line);
  const longest = Math.max(...lines.map((other) => other.end - other.start));
  const long = (other: Line) =>
    other.end - other.start >= Math.max(12 * line.size, 0.4 * longest);
  const level = (other?: Line) =>
    !!other &&
    long(line) &&
    long(other) &&
    Math.abs(other.end - line.end) <= 0.3 * line.size;
  const gap =
    level(lines[index - 1]) || level(lines[index + 1])
      ? 0
      : (rightEdge(page, line) ?? Infinity) - line.end;
  const latin =
    !wide.test(Array.from(line.text.trimEnd()).at(-1) ?? "") &&
    !wide.test(Array.from(nextLine.text.trimStart())[0] ?? "");
  // A Latin word also needs its space; Japanese lines vary a little.
  const slack = latin ? 0.3 * line.size : -0.15 * line.size;
  return gap > firstWordWidth(next, nextLine) + slack;
}

function paragraphOf(page: Page, line: Line, from: "first" | "last") {
  const map = page.source.paragraphs;
  if (!map?.size) return;
  const indices = from === "first" ? line.items : [...line.items].reverse();
  for (const index of indices) {
    const item = page.source.items[index];
    if (blank(item.str)) continue;
    return item.content === undefined ? undefined : map.get(item.content);
  }
}

/** Whether a paragraph starts at `b`, the line printed after `a`. */
function breaks(pa: Page, a: Line, pb: Page, b: Line): boolean {
  const tagA = paragraphOf(pa, a, "last");
  const tagB = paragraphOf(pb, b, "first");
  if (tagA !== undefined && tagB !== undefined) return tagA !== tagB;

  if (a.direction !== b.direction) return true;
  const size = Math.max(a.size, b.size);
  // Headings change the font or its size. Compared where the lines meet, so
  // emphasis in another font that wraps onto the next line still runs on.
  const { tail } = a;
  const { head } = b;
  if (tail.font !== head.font) return true;
  if (Math.max(tail.size, head.size) > 1.15 * Math.min(tail.size, head.size))
    return true;
  if (opening.test(b.text)) return true;
  // Rows of a table or of label: value fields.
  if (Math.max(a.spread, b.spread) >= 1.2 * size) return true;
  // The bullet of a list item hangs before its wrapped lines.
  const hanging = /^[・•●○◎◆◇■□※＊*]\s*/u.exec(a.text)?.[0];

  if (pa === pb && a.block === b.block) {
    const step = b.position - a.position;
    if (step <= 0) return true;
    const spacing = pa.blocks.get(a.block)!.spacing;
    if (spacing !== undefined && step > spacing + 0.35 * size) return true;
    if (spacing === undefined && step > 2.2 * size) return true;
    let left = a.start;
    if (hanging) {
      const first = pa.source.items[a.items[0]];
      const g = frame(first);
      if (first.str.startsWith(hanging))
        left = g.start + offsetAt(first, g.length, hanging.length);
    }
    if (b.start > left + 0.5 * size) return true;
    return stopsShort(pa, a, pb, b);
  }

  // Across columns, pictures and pages the text continues only when the line
  // fills its block and the next one starts flush with its own block.
  const linesA = pa.blocks.get(a.block)!.lines;
  const linesB = pb.blocks.get(b.block)!.lines;
  if (linesA.length < 2 || linesB.length < 2) return true;
  if (b.start > leftEdge(pb, b) + 0.5 * size) return true;
  return stopsShort(pa, a, pb, b);
}

// PDF.js shows vertical punctuation in its vertical presentation form.
const verticalForms: Record<string, string> = {
  "︐": "，",
  "︑": "、",
  "︒": "。",
  "︓": "：",
  "︔": "；",
  "︕": "！",
  "︖": "？",
  "︗": "〖",
  "︘": "〗",
  "︙": "…",
  "︰": "‥",
  "︱": "—",
  "︲": "–",
  "︳": "＿",
  "︵": "（",
  "︶": "）",
  "︷": "｛",
  "︸": "｝",
  "︹": "〔",
  "︺": "〕",
  "︻": "【",
  "︼": "】",
  "︽": "《",
  "︾": "》",
  "︿": "〈",
  "﹀": "〉",
  "﹁": "「",
  "﹂": "」",
  "﹃": "『",
  "﹄": "』",
  "﹇": "［",
  "﹈": "］",
};

function horizontalForms(text: string) {
  return text.replace(/[︐-︙︰-﹈]/gu, (char) => verticalForms[char] ?? char);
}

// Japanese punctuation and brackets, which carry their own blank.
const punctuation = /[、-〿・！-／：-＠［-｀｛-･]/u;

type Glyph = {
  text: string;
  /** Where it starts and where the next character starts (PDF units). */
  start: number;
  end: number;
  size: number;
};

/** The selected characters of a line. Japanese is set without spaces, and
 * PDF.js puts one wherever characters stand a little apart: after the
 * punctuation of a proportional font, whose glyph is narrower than its cell,
 * and between letter-spaced characters. A space between two wide characters
 * is left out next to punctuation, or when the gap is a fraction of a
 * character. A wider gap between two letters (a family and a given name)
 * keeps its space. */
export type PdfGlyph = { item: number; offset: number };
export type PdfMappedParagraph = {
  text: string;
  glyphs: (PdfGlyph | undefined)[];
  boundaries?: number[];
};

type PdfMappedLines = PdfMappedParagraph & { lineStarts: number[] };

function selectedText(
  source: SelectedPage,
  line: Line,
  map?: (PdfGlyph | undefined)[],
) {
  const glyphs: (Glyph & PdfGlyph)[] = [];
  for (const index of line.items) {
    const range = source.selected.get(index);
    if (!range) continue;
    const item = source.items[index];
    const g = frame(item);
    const str = item.vertical ? horizontalForms(item.str) : item.str;
    for (let k = range[0]; k < range[1]; ) {
      const text = String.fromCodePoint(str.codePointAt(k)!);
      glyphs.push({
        text,
        item: index,
        offset: k,
        start: g.start + offsetAt(item, g.length, k),
        end: g.start + offsetAt(item, g.length, k + text.length),
        size: g.size,
      });
      k += text.length;
    }
  }
  let text = "";
  let spaces = "";
  let before: Glyph | undefined;
  let pending: PdfGlyph[] = [];
  for (const glyph of glyphs) {
    if (blank(glyph.text)) {
      spaces += glyph.text;
      if (map) pending.push(glyph);
      continue;
    }
    const gap =
      before && wide.test(before.text) && wide.test(glyph.text)
        ? (glyph.start - before.end) / Math.max(before.size, glyph.size)
        : Infinity;
    const tight =
      gap < 0.25 ||
      (gap < 0.9 &&
        (punctuation.test(before!.text) || punctuation.test(glyph.text)));
    text += (tight ? "" : spaces) + glyph.text;
    if (map) {
      if (!tight) map.push(...pending);
      for (let unit = 0; unit < glyph.text.length; unit++)
        map.push({ item: glyph.item, offset: glyph.offset + unit });
      pending = [];
    }
    spaces = "";
    before = glyph;
  }
  if (map) map.push(...pending);
  return text + spaces;
}

/** The selected text, one paragraph per line. */
export function paragraphText(pages: SelectedPage[]): string {
  const paragraphs: string[] = [];
  let current = "";
  let previous: { page: Page; line: Line } | undefined;
  for (const source of pages) {
    const page = analyse(source);
    for (const line of page.lines) {
      const text = tidyLine(selectedText(source, line));
      if (!text) continue;
      if (previous && breaks(previous.page, previous.line, page, line)) {
        paragraphs.push(current);
        current = "";
      }
      current = joinLine(current, text);
      previous = { page, line };
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs.join("\n");
}

function crossesCell(source: SelectedPage, from: PdfGlyph, to: PdfGlyph) {
  const a = source.items[from.item];
  const b = source.items[to.item];
  const ta = a.content && source.paragraphs?.get(a.content);
  const tb = b.content && source.paragraphs?.get(b.content);
  if (typeof ta === "number" && typeof tb === "number" && ta !== tb)
    return true;
  const ga = frame(a);
  const gb = from.item === to.item ? ga : frame(b);
  const fromEnd =
    ga.start +
    offsetAt(
      a,
      ga.length,
      from.offset + (a.str.codePointAt(from.offset)! > 0xffff ? 2 : 1),
    );
  const toStart = gb.start + offsetAt(b, gb.length, to.offset);
  return (
    ga.direction !== gb.direction ||
    toStart - fromEnd >= 1.2 * Math.max(ga.size, gb.size)
  );
}

/** The same line and paragraph rules, retaining each output unit's source. */
export function mappedPdfParagraphs(source: SelectedPage): PdfMappedLines[] {
  const page = analyse(source);
  const paragraphs: PdfMappedLines[] = [];
  let current: PdfMappedLines = {
    text: "",
    glyphs: [],
    boundaries: [],
    lineStarts: [],
  };
  let previous: Line | undefined;
  for (const line of page.lines) {
    const glyphs: PdfMappedParagraph["glyphs"] = [];
    const raw = selectedText(source, line, glyphs);
    const text = tidyLine(raw);
    if (!text) continue;
    if (previous && breaks(page, previous, page, line)) {
      paragraphs.push(current);
      current = { text: "", glyphs: [], boundaries: [], lineStarts: [] };
    }
    const joined = joinLine(current.text, text);
    const gap = joined.length - current.text.length - text.length;
    if (gap < 0) current.glyphs.pop();
    if (gap > 0) current.glyphs.push(undefined);
    if (previous && previous.block !== line.block && current.glyphs.length)
      current.boundaries!.push(current.glyphs.length);
    current.lineStarts.push(current.glyphs.length);
    current.text = joined;
    const first = raw.length - raw.trimStart().length;
    const last = raw.trimEnd().length;
    const spaces = /\s+/y;
    let prior: PdfGlyph | undefined;
    for (let index = first; index < last; ) {
      const glyph = glyphs[index];
      if (glyph && raw[index].trim()) {
        if (prior && crossesCell(source, prior, glyph))
          current.boundaries!.push(current.glyphs.length);
        prior = glyph;
      }
      current.glyphs.push(glyph);
      spaces.lastIndex = index;
      const whitespace = spaces.exec(raw);
      index += whitespace?.[0].length ?? 1;
    }
    previous = line;
  }
  if (current.text) paragraphs.push(current);
  return paragraphs;
}

/** Whether two selected page fragments continue the same paragraph. */
export function continuesPdfParagraph(
  before: SelectedPage,
  after: SelectedPage,
) {
  const left = analyse(before);
  const right = analyse(after);
  const a = [...left.lines]
    .reverse()
    .find((line) => tidyLine(selectedText(before, line)));
  const b = right.lines.find((line) => tidyLine(selectedText(after, line)));
  // Tree paragraph numbers are assigned independently for each page.
  // If either page has a paragraph tag, there is no shared identity to join.
  return (
    !!a &&
    !!b &&
    paragraphOf(left, a, "last") === undefined &&
    paragraphOf(right, b, "first") === undefined &&
    !breaks(left, a, right, b)
  );
}
