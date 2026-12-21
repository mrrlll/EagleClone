import type {
  StructTreeContent,
  StructTreeNode,
} from "pdfjs-dist/types/src/display/api";
import { joinWrappedLines } from "./joinWrappedLines";
import { paragraphText, type SelectedPage } from "./pdfParagraphs";
import { pdfPageTextItems, textLayerSpans } from "./pdfTextRuns";

type PageProxy = { getStructTree(): Promise<StructTreeNode | null> };

export type PdfSelectionPage = {
  page: PageProxy;
  /** Number of text-layer spans, to check them against the text items. */
  count: number;
  number: number;
  matches: boolean;
  /** Selected UTF-16 range [from, to) of each text-layer span, by index. */
  selected: Map<number, [number, number]>;
};

/** Which characters of which text-layer spans a selection covers. */
export function selectedPdfSpans(
  scroll: HTMLElement,
  range: Range,
  pdfPage: (number: number) => object | null | undefined,
): PdfSelectionPage[] {
  const pages: PdfSelectionPage[] = [];
  for (const layer of scroll.querySelectorAll<HTMLElement>(".textLayer")) {
    if (!range.intersectsNode(layer)) continue;
    const number = Number(
      layer.closest<HTMLElement>(".page")?.dataset.pageNumber,
    );
    const page = number ? pdfPage(number) : undefined;
    if (!page) continue;
    const selected = new Map<number, [number, number]>();
    const spans = textLayerSpans(layer);
    spans.forEach((span, index) => {
      if (!range.intersectsNode(span)) return;
      const part = document.createRange();
      part.selectNodeContents(span);
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
        part.setStart(range.startContainer, range.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
        part.setEnd(range.endContainer, range.endOffset);
      if (part.collapsed) return;
      const before = document.createRange();
      before.setStart(span, 0);
      before.setEnd(part.startContainer, part.startOffset);
      const from = before.toString().length;
      const to = from + part.toString().length;
      if (to > from) selected.set(index, [from, to]);
    });
    if (selected.size) {
      const items = pdfPageTextItems(page);
      const matches =
        items?.length === spans.length &&
        Array.from(spans).every(
          (span, index) => span.textContent === items[index].str,
        );
      pages.push({
        page: page as PageProxy,
        count: spans.length,
        number,
        matches,
        selected,
      });
    }
  }
  return pages;
}

// Tags that sit inside a paragraph rather than making one.
const inline = new Set([
  "Span",
  "Quote",
  "Note",
  "Reference",
  "BibEntry",
  "Code",
  "Link",
  "Annot",
  "Ruby",
  "RB",
  "RT",
  "RP",
  "Warichu",
  "WT",
  "WP",
  "Em",
  "Strong",
  "Sub",
  "NonStruct",
]);

/** Paragraph number of each marked-content id, from the page's tags. */
export async function tagParagraphs(
  page: PageProxy,
  tree = page.getStructTree().catch(() => null),
) {
  const structure = await tree;
  const map = new Map<string, number>();
  if (!structure) return map;
  let count = 0;
  const visit = (node: StructTreeNode, paragraph: number | undefined) => {
    const own = inline.has(node.role) ? paragraph : count++;
    for (const child of node.children) {
      if ("role" in child) visit(child, own);
      else if (
        (child as StructTreeContent).type === "content" &&
        own !== undefined
      )
        map.set((child as StructTreeContent).id, own);
    }
  };
  for (const child of structure.children)
    if ("role" in child) visit(child, undefined);
  return map;
}

/** The selection with only the wrapped lines joined, or every line joined
 * (as before) when the text positions are not known. */
export async function pdfParagraphText(
  pages: PdfSelectionPage[],
  plain: string,
): Promise<string> {
  const sources: SelectedPage[] = [];
  for (const { page, count, selected } of pages) {
    const items = pdfPageTextItems(page);
    if (items?.length !== count) return joinWrappedLines(plain);
    sources.push({ items, selected, paragraphs: await tagParagraphs(page) });
  }
  if (!sources.length) return joinWrappedLines(plain);
  // Like PDF.js's own copy: vertical punctuation forms, ligatures and the
  // like become the ordinary characters.
  const { normalizeUnicode } = await import("pdfjs-dist");
  return normalizeUnicode(paragraphText(sources));
}
