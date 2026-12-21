import type { PdfReadingEntry } from "../../generated/PdfReadingEntry";
import type { PdfReadingToken } from "../../generated/PdfReadingToken";
import type { PdfSelectionPage } from "./pdfParagraphCopy";
import {
  readingLayout,
  readingRegion,
  maxReadingIndex,
  taggedReadingEvidence,
  type ReadingLayout,
} from "./pdfReadingLayout";
import {
  continuesPdfParagraph,
  mappedPdfParagraphs,
  type SelectedPage,
} from "./pdfParagraphs";
import { joinLine } from "./joinWrappedLines";
import {
  hasInlineReading,
  resolveReadings,
  withFurigana,
  type IndexedReading,
} from "./pdfReadingResolver";

export type AnalyseReading = (
  text: string,
) => Promise<readonly PdfReadingToken[]>;

export async function selectionLayouts(pages: PdfSelectionPage[]) {
  if (!pages.length || pages.some(({ matches }) => !matches))
    throw new Error("本文の位置を確認できません。本文を選択し直してください。");
  return Promise.all(
    pages.map(async (page) => {
      const layout = await readingLayout(page.page);
      if (!layout) throw new Error("本文を選択し直してください。");
      return { page, layout };
    }),
  );
}

export function selectedReadingTarget(
  page: PdfSelectionPage,
  layout: ReadingLayout,
) {
  const positions = Array.from(page.selected).flatMap(([item, [start, end]]) =>
    (layout.positions.get(item) ?? []).slice(start, end).filter(Boolean),
  );
  const first = positions[0];
  const last = positions.at(-1);
  if (
    !first ||
    !last ||
    positions.some((position) => position.paragraph !== first.paragraph) ||
    positions.some(
      (position, index) =>
        index > 0 && position.start <= positions[index - 1].start,
    )
  )
    return null;
  const row = layout.paragraphs[first.paragraph];
  if (!readingRegion(row, first.start, last.start + 1)) return null;
  for (let i = first.start; i <= last.start; i++) {
    const glyph = row.glyphs[i];
    const range = glyph && page.selected.get(glyph.item);
    if (
      row.text[i].trim() &&
      (!glyph || !range || glyph.offset < range[0] || glyph.offset >= range[1])
    )
      return null;
  }
  return {
    row,
    start: first.start,
    end: last.start + 1,
    page: page.number,
    offset: paragraphOffset(layout, first.paragraph),
  };
}

export function paragraphOffset(layout: ReadingLayout, index: number) {
  return layout.paragraphs
    .slice(0, index)
    .reduce((offset, paragraph) => offset + paragraph.text.length + 1, 0);
}

export async function copyReadingText(
  pages: PdfSelectionPage[],
  entries: readonly PdfReadingEntry[],
  index: readonly IndexedReading[],
  analyse: AnalyseReading,
  signal: AbortSignal,
  incompleteIndex = false,
) {
  const layouts = await selectionLayouts(pages);
  const indexedPages = new Set(index.map(({ page }) => page));
  const evidence = [
    ...index,
    ...layouts.flatMap(({ page, layout }) =>
      indexedPages.has(page.number)
        ? []
        : taggedReadingEvidence(layout, page.number),
    ),
  ];
  const capped = incompleteIndex || evidence.length > maxReadingIndex;
  const { normalizeUnicode } = await import("pdfjs-dist");
  const output: { text: string; plain: string }[] = [];
  let previous: SelectedPage | undefined;
  for (const { page, layout } of layouts) {
    signal.throwIfAborted();
    const hide = new Set(
      layout.pairs
        .filter(({ base }) =>
          base.some(({ item, start, end }) => {
            const range = page.selected.get(item);
            return range && range[0] < end && start < range[1];
          }),
        )
        .flatMap(({ small }) => small),
    );
    const source = {
      items: layout.items,
      selected: page.selected,
      paragraphs: layout.tags,
      ruby: hide,
    };
    const selected = mappedPdfParagraphs(source);
    let continuation = !!previous && continuesPdfParagraph(previous, source);
    const resolved = new Map<
      number,
      Awaited<ReturnType<typeof resolveReadings>>
    >();
    for (const paragraph of selected) {
      const insertions: { start: number; end: number; replacement: string }[] =
        [];
      const byRow = new Map<number, Map<number, number>>();
      paragraph.glyphs.forEach((glyph, outputIndex) => {
        if (!glyph) return;
        const position = layout.positions.get(glyph.item)?.[glyph.offset];
        if (!position) return;
        const mapping = byRow.get(position.paragraph) ?? new Map();
        mapping.set(position.start, outputIndex);
        byRow.set(position.paragraph, mapping);
      });
      for (const [rowIndex, mapping] of byRow) {
        signal.throwIfAborted();
        const row = layout.paragraphs[rowIndex];
        let readings = resolved.get(rowIndex);
        if (!readings) {
          const tokens = await analyse(row.text);
          signal.throwIfAborted();
          readings = await resolveReadings(
            row,
            page.number,
            paragraphOffset(layout, rowIndex),
            entries,
            evidence,
            tokens,
            capped,
          );
          resolved.set(rowIndex, readings);
        }
        for (const reading of readings) {
          if (!reading.reading || hasInlineReading(row.text, reading.end))
            continue;
          const start = mapping.get(reading.start);
          const last = mapping.get(reading.end - 1);
          if (start === undefined || last === undefined || last < start)
            continue;
          if (
            Array.from(
              { length: reading.end - reading.start },
              (_, i) => reading.start + i,
            ).some((position) => row.uncertain.has(position))
          )
            continue;
          const surface = row.text.slice(reading.start, reading.end);
          if (paragraph.text.slice(start, last + 1) !== surface) continue;
          insertions.push({
            start,
            end: last + 1,
            replacement: withFurigana(surface, reading.reading),
          });
        }
      }
      let from = 0;
      let text = "";
      for (const { start, end, replacement } of insertions.sort(
        (a, b) => a.start - b.start,
      )) {
        text +=
          normalizeUnicode(paragraph.text.slice(from, start)) + replacement;
        from = end;
      }
      text += normalizeUnicode(paragraph.text.slice(from));
      const prior = output.at(-1);
      if (continuation && prior) {
        const plain = joinLine(prior.plain, paragraph.text);
        const gap = plain.length - prior.plain.length - paragraph.text.length;
        if (gap < 0) prior.text = prior.text.slice(0, -1);
        if (gap > 0) prior.text += " ";
        prior.text += text;
        prior.plain = plain;
      } else output.push({ text, plain: paragraph.text });
      continuation = false;
    }
    if (selected.length) previous = source;
  }
  return output.map(({ text }) => text).join("\n");
}
