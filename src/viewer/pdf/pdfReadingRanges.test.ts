import { expect, it, vi } from "vitest";
import type { PdfSelectionPage } from "./pdfParagraphCopy";
import { copyReadingText, selectedReadingTarget } from "./pdfReadingCopy";
import { buildReadingLayout, readingRegion } from "./pdfReadingLayout";
import { paragraphText, type PdfTextItem } from "./pdfParagraphs";

const layouts = new Map();
vi.mock("./pdfTextRuns", () => ({
  pdfPageTextItems: (page: object) => layouts.get(page),
}));
vi.mock("pdfjs-dist", () => ({ normalizeUnicode: (text: string) => text }));

const item = (
  str: string,
  x: number,
  y: number,
  content?: string,
): PdfTextItem => ({
  str,
  transform: [12, 0, 0, 12, x, y],
  fontName: "F",
  width: str.length * 12,
  height: 12,
  vertical: false,
  eol: true,
  content,
});

function selection(
  items: PdfTextItem[],
  tags: Map<string, number>,
  number = 1,
): PdfSelectionPage {
  const page = {
    getStructTree: async () => ({
      role: "Root",
      children: Array.from(tags.keys(), (id) => ({
        role: "P",
        children: [{ type: "content" as const, id }],
      })),
    }),
  };
  layouts.set(page, items);
  return {
    page,
    count: items.length,
    number,
    matches: true,
    selected: new Map(items.map(({ str }, i) => [i, [0, str.length]])),
  };
}

it("新コピーは別ページの同じローカルタグ番号で段落を結合しない", async () => {
  const a = [item("第一章。", 30, 500, "a")];
  const b = [item("第二章。", 30, 500, "b")];
  const ta = new Map([["a", 0]]);
  const tb = new Map([["b", 0]]);
  const pages = [selection(a, ta), selection(b, tb, 2)];
  const signal = new AbortController().signal;
  expect(await copyReadingText(pages, [], [], async () => [], signal)).toBe(
    "第一章。\n第二章。",
  );
  expect(
    paragraphText([
      { items: a, paragraphs: ta, selected: pages[0].selected },
      { items: b, paragraphs: tb, selected: pages[1].selected },
    ]),
  ).toBe("第一章。第二章。");
});

it("独立した同一行セルをまたげず、同じセルの複数の文字項目は選べる", () => {
  const items = [
    { ...item("東", 30, 500, "a"), eol: false },
    { ...item("京", 42, 500, "a"), eol: false },
    item("大阪", 78, 500, "b"),
  ];
  const tags = new Map([
    ["a", 0],
    ["b", 1],
  ]);
  const layout = buildReadingLayout(items, tags, null);
  const page = selection(items, tags);
  expect(selectedReadingTarget(page, layout)).toBeNull();
  page.selected.delete(2);
  const target = selectedReadingTarget(page, layout)!;
  expect(target.row.text.slice(target.start, target.end)).toBe("東京");
  expect(readingRegion(target.row, target.start, target.end)?.end).toBeLessThan(
    target.row.text.length,
  );
});

it("コピーでは連続する左右の段も読みの登録範囲では分ける", () => {
  const items = [
    item("灯台から海まで", 30, 525),
    item("どこまでも続く", 30, 505),
    item("ような長い道を", 200, 525),
    item("歩いて帰った。", 200, 505),
  ];
  const tags = new Map(items.map((_, i) => [String(i), 0]));
  items.forEach((item, i) => {
    item.content = String(i);
  });
  const layout = buildReadingLayout(items, tags, null);
  expect(layout.paragraphs).toHaveLength(1);
  const page = selection(items, tags);
  page.selected = new Map([
    [1, [5, 7]],
    [2, [0, 3]],
  ]);
  expect(selectedReadingTarget(page, layout)).toBeNull();
  page.selected = new Map([
    [0, [4, 7]],
    [1, [0, 3]],
  ]);
  expect(selectedReadingTarget(page, layout)).not.toBeNull();
});
