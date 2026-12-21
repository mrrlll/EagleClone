import type { PDFPageProxy } from "pdfjs-dist";
import type { StructTreeNode } from "pdfjs-dist/types/src/display/api";
import { tagParagraphs, type PdfSelectionPage } from "./pdfParagraphCopy";
import {
  frame,
  mappedPdfParagraphs,
  offsetAt,
  rawPdfLines,
  type PdfMappedParagraph,
  type PdfTextItem,
} from "./pdfParagraphs";
import { pdfPageTextItems, readPdfTextItems } from "./pdfTextRuns";

export const han = /[\p{Script=Han}々]/u;
const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー・\s]+$/u;
export const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

type Part = { item: number; start: number; end: number };
export type PdfRuby = {
  start: number;
  end: number;
  reading: string;
  tagged: boolean;
};
type Pair = { base: Part[]; small: number[]; reading: string; tagged: boolean };
export type ReadingParagraph = PdfMappedParagraph & {
  ruby: PdfRuby[];
  uncertain: Set<number>;
};
export type ReadingLayout = {
  paragraphs: ReadingParagraph[];
  items: PdfTextItem[];
  tags: Map<string, number>;
  pairs: Pair[];
  hidden: Set<number>;
  positions: Map<number, { paragraph: number; start: number }[]>;
};

function whole(items: PdfTextItem[], indexes: number[]) {
  return indexes.map((item) => ({
    item,
    start: 0,
    end: items[item].str.length,
  }));
}

function taggedPairs(items: PdfTextItem[], tree: StructTreeNode | null) {
  const pairs: Pair[] = [];
  const byContent = new Map<string, number[]>();
  items.forEach((item, index) => {
    for (const id of item.ancestors ?? (item.content ? [item.content] : [])) {
      const group = byContent.get(id) ?? [];
      group.push(index);
      byContent.set(id, group);
    }
  });
  const descend = (node: StructTreeNode): number[] =>
    node.children.flatMap((child) =>
      "role" in child
        ? child.role === "Ruby"
          ? []
          : descend(child)
        : child.type === "content"
          ? (byContent.get(child.id) ?? [])
          : [],
    );
  function visit(node: StructTreeNode) {
    if (node.role === "Ruby") {
      const children = node.children.filter(
        (child): child is StructTreeNode => "role" in child,
      );
      const bases = children.filter(({ role }) => role === "RB").map(descend);
      const readings = children
        .filter(({ role }) => role === "RT")
        .map(descend);
      const decorations = children
        .filter(({ role }) => role === "RP")
        .flatMap(descend);
      const add = (base: number[], readingItems: number[], extra: number[]) => {
        const reading = [...new Set(readingItems)]
          .map((i) => items[i].str)
          .join("")
          .trim();
        const small = [...new Set([...readingItems, ...extra])];
        if (
          base.length &&
          reading &&
          !base.some((item) => small.includes(item))
        )
          pairs.push({
            base: whole(items, [...new Set(base)]),
            small,
            reading,
            tagged: true,
          });
      };
      if (
        bases.length === readings.length &&
        bases.length > 1 &&
        decorations.length === 0
      )
        bases.forEach((base, i) => add(base, readings[i], []));
      else add(bases.flat(), readings.flat(), decorations);
    }
    for (const child of node.children) if ("role" in child) visit(child);
  }
  if (tree) visit(tree);
  return pairs;
}

function geometricPairs(items: PdfTextItem[], excluded: Set<number>) {
  const pairs: Pair[] = [];
  const uncertain = new Set<number>();
  const lines = rawPdfLines(items, excluded);
  lines.forEach((small, index) => {
    const reading = small.text.replace(/\s+/g, "");
    if (!reading || !kana.test(reading) || /^([・ー])\1*$/u.test(reading))
      return;
    const matches = lines
      .slice(Math.max(0, index - 6), index + 7)
      .filter(
        (parent) =>
          parent.direction === small.direction &&
          parent.size >= 1.55 * small.size &&
          parent.position - small.position >= 0.42 * parent.size &&
          parent.position - small.position <= 1.15 * parent.size &&
          small.start >= parent.start - 0.4 * parent.size &&
          small.end <= parent.end + 0.4 * parent.size &&
          small.start < parent.end &&
          small.end > parent.start,
      );
    if (!matches.length) return;
    const candidates = matches.map((parent) => {
      const base: Part[] = [];
      const centers: number[] = [];
      for (const item of parent.items) {
        const entry = items[item];
        const g = frame(entry);
        for (const { segment, index: start } of graphemes.segment(entry.str)) {
          const end = start + segment.length;
          const lo = g.start + offsetAt(entry, g.length, start);
          const hi = g.start + offsetAt(entry, g.length, end);
          const center = (lo + hi) / 2;
          if (
            center < small.start - 0.13 * g.size ||
            center > small.end + 0.13 * g.size
          )
            continue;
          if (!segment.trim()) continue;
          base.push({ item, start, end });
          centers.push(center);
        }
      }
      const middle =
        ((centers[0] ?? Infinity) + (centers.at(-1) ?? Infinity)) / 2;
      const surface = base
        .map((p) => items[p.item].str.slice(p.start, p.end))
        .join("");
      return {
        base,
        valid:
          han.test(surface) &&
          /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ー]+$/u.test(
            surface,
          ) &&
          Math.abs(middle - (small.start + small.end) / 2) <=
            0.35 * parent.size,
      };
    });
    if (candidates.length === 1 && candidates[0].valid) {
      pairs.push({
        base: candidates[0].base,
        small: small.items,
        reading,
        tagged: false,
      });
    } else {
      for (const { base } of candidates)
        for (const { item } of base) uncertain.add(item);
    }
  });
  return { pairs, uncertain };
}

export function buildReadingLayout(
  items: PdfTextItem[],
  tags: Map<string, number>,
  tree: StructTreeNode | null,
): ReadingLayout {
  const tagged = taggedPairs(items, tree);
  const excluded = new Set(tagged.flatMap((pair) => pair.small));
  const geo = geometricPairs(items, excluded);
  const taggedBases = new Set(
    tagged.flatMap((pair) => pair.base.map(({ item }) => item)),
  );
  const candidates = [
    ...tagged,
    ...geo.pairs.filter(
      (pair) => !pair.base.some(({ item }) => taggedBases.has(item)),
    ),
  ];
  const hidden = new Set(candidates.flatMap((pair) => pair.small));
  const selected = new Map(
    items.map((item, i): [number, [number, number]] => [
      i,
      [0, item.str.length],
    ]),
  );
  const paragraphs: ReadingParagraph[] = mappedPdfParagraphs({
    items,
    selected,
    paragraphs: tags,
    ruby: hidden,
  }).map((paragraph) => ({ ...paragraph, ruby: [], uncertain: new Set() }));
  const positions: ReadingLayout["positions"] = new Map();
  paragraphs.forEach((row, paragraph) =>
    row.glyphs.forEach((glyph, start) => {
      if (!glyph) return;
      const entries = positions.get(glyph.item) ?? [];
      entries[glyph.offset] = { paragraph, start };
      positions.set(glyph.item, entries);
      if (geo.uncertain.has(glyph.item)) row.uncertain.add(start);
    }),
  );
  const pairs = candidates.filter((pair) => {
    const bounds = pair.base.flatMap(({ item, start, end }) =>
      (positions.get(item) ?? []).slice(start, end).filter(Boolean),
    );
    const first = bounds[0];
    const last = bounds.at(-1);
    if (
      !first ||
      !last ||
      bounds.some((bound) => bound.paragraph !== first.paragraph)
    )
      return false;
    const row = paragraphs[first.paragraph];
    if (!readingRegion(row, first.start, last.start + 1)) return false;
    const surface = row.text.slice(first.start, last.start + 1);
    if (
      !surface ||
      [...surface].filter((ch) => ch.trim()).length >
        bounds.filter((bound) => row.text[bound.start].trim()).length
    )
      return false;
    row.ruby.push({
      start: first.start,
      end: last.start + 1,
      reading: pair.reading,
      tagged: pair.tagged,
    });
    return true;
  });
  // Restore the original small text if its parent could not be mapped.
  for (const pair of candidates) {
    if (!pairs.includes(pair))
      for (const item of pair.small) hidden.delete(item);
  }
  return { paragraphs, items, tags, pairs, hidden, positions };
}

type CachedLayout = {
  promise: Promise<ReadingLayout | null>;
  key: WeakRef<object>;
};
const layouts = new WeakMap<object, CachedLayout>();
const recentLayouts = new Set<CachedLayout>();

export function forgetReadingLayout(page: object) {
  const cached = layouts.get(page);
  if (cached) recentLayouts.delete(cached);
  layouts.delete(page);
}

export function readingLayout(page: PDFPageProxy | PdfSelectionPage["page"]) {
  const items = pdfPageTextItems(page);
  if (!items) return Promise.resolve(null);
  let cached = layouts.get(page);
  if (cached && recentLayouts.delete(cached)) {
    recentLayouts.add(cached);
    return cached.promise;
  }
  const promise = makeLayout(page, items);
  const units = items.reduce((size, item) => size + item.str.length, 0);
  if (units <= 32000) {
    cached = { promise, key: new WeakRef(page) };
    layouts.set(page, cached);
    recentLayouts.add(cached);
    if (recentLayouts.size > 8) {
      const oldest = recentLayouts.values().next().value!;
      recentLayouts.delete(oldest);
      const key = oldest.key.deref();
      if (key) layouts.delete(key);
    }
  }
  return promise;
}

async function makeLayout(
  page: PdfSelectionPage["page"],
  items: PdfTextItem[],
) {
  const tree = page.getStructTree().catch(() => null);
  return buildReadingLayout(items, await tagParagraphs(page, tree), await tree);
}

export async function scanReadingLayout(page: PDFPageProxy) {
  const cached = await readingLayout(page);
  if (cached) return cached;
  return makeLayout(page, await readPdfTextItems(page));
}

/** A reading registration belongs to a single column or table cell. */
export function readingRegion(
  row: ReadingParagraph,
  start: number,
  end: number,
) {
  if (start < 0 || start >= end || end > row.text.length) return null;
  const boundaries = row.boundaries ?? [];
  if (boundaries.some((boundary) => start < boundary && boundary < end))
    return null;
  return {
    start: boundaries.filter((boundary) => boundary <= start).at(-1) ?? 0,
    end: boundaries.find((boundary) => boundary >= end) ?? row.text.length,
  };
}

export type IndexedReading = { page: number; surface: string; reading: string };
export const maxReadingIndex = 16384;

export function taggedReadingEvidence(
  layout: ReadingLayout,
  page: number,
): IndexedReading[] {
  return layout.paragraphs.flatMap((row) =>
    row.ruby.flatMap((ruby) => {
      const surface = row.text.slice(ruby.start, ruby.end).normalize("NFC");
      if (
        !ruby.tagged ||
        surface.length < 2 ||
        surface.length > 128 ||
        !/^[\p{Script=Han}々][\p{Script=Han}々\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(
          surface,
        )
      )
        return [];
      return [{ page, surface, reading: ruby.reading }];
    }),
  );
}
