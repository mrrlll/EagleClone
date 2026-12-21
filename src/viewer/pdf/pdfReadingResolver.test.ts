import { describe, expect, it } from "vitest";
import type { PdfReadingEntry } from "../../generated/PdfReadingEntry";
import type { PdfTextItem } from "./pdfParagraphs";
import { buildReadingLayout, type ReadingParagraph } from "./pdfReadingLayout";
import {
  hasInlineReading,
  readingPosition,
  resolveReadings,
  withFurigana,
} from "./pdfReadingResolver";
import type { StructTreeNode } from "pdfjs-dist/types/src/display/api";

const row = (text: string): ReadingParagraph => ({
  text,
  glyphs: [],
  ruby: [],
  uncertain: new Set(),
});
const entry = (reading: string, preferred = false): PdfReadingEntry => ({
  id: reading,
  surface: "深淵",
  reading,
  position: null,
  preferred,
});
const guess = [{ start: 0, end: 2, reading: "しんえん", ambiguous: false }];
const item = (
  str: string,
  x: number,
  y: number,
  size: number,
  content?: string,
): PdfTextItem => ({
  str,
  width: size * str.length,
  height: size,
  transform: [size, 0, 0, size, x, y],
  fontName: "F",
  vertical: false,
  eol: true,
  content,
});

describe("PDFの読み", () => {
  it("個別修正、元ルビ、PDF辞書、別ページ、推定の優先順", async () => {
    const text = row("深淵を覗く");
    const elsewhere = [{ page: 3, surface: "深淵", reading: "あびす" }];
    const pdf = entry("しんぶち");
    expect((await resolveReadings(text, 1, 0, [], [], guess))[0]).toMatchObject(
      { reading: "しんえん", source: "推定" },
    );
    expect(
      (await resolveReadings(text, 1, 0, [], elsewhere, guess))[0],
    ).toMatchObject({ reading: "あびす", source: "3ページのルビ" });
    expect(
      (await resolveReadings(text, 1, 0, [pdf], elsewhere, guess))[0],
    ).toMatchObject({ reading: "しんぶち", source: "このPDFの辞書" });
    text.ruby.push({ start: 0, end: 2, reading: "アビス", tagged: true });
    expect(
      (await resolveReadings(text, 1, 0, [pdf], elsewhere, guess))[0],
    ).toMatchObject({ reading: "アビス", source: "原文のルビ" });
    const here = {
      ...entry("ふかみ"),
      position: await readingPosition(1, 0, text.text, 0, 2),
    };
    expect(
      (await resolveReadings(text, 1, 0, [here, pdf], elsewhere, guess))[0],
    ).toMatchObject({
      reading: "ふかみ",
      original: "アビス",
      source: "ここだけの修正",
    });
    expect(
      (await resolveReadings(text, 1, 1, [here, pdf], elsewhere, guess))[0]
        .reading,
    ).toBe("アビス");
  });

  it("別箇所の異読や辞書の競合は下位の推定で確定しない", async () => {
    const text = row("深淵");
    const other = [
      { page: 2, surface: "深淵", reading: "あびす" },
      { page: 3, surface: "深淵", reading: "しんえん" },
    ];
    const first = (await resolveReadings(text, 1, 0, [], other, guess))[0];
    expect(first.reading).toBeUndefined();
    expect(first.candidates).toHaveLength(2);
    expect(
      (
        await resolveReadings(
          text,
          1,
          0,
          [entry("ふかみ"), entry("アビス", true)],
          other,
          guess,
        )
      )[0].reading,
    ).toBe("アビス");
    expect(
      await resolveReadings(
        row("小鳥遊"),
        1,
        0,
        [],
        [],
        [{ start: 0, end: 3, reading: null, ambiguous: true }],
      ),
    ).toEqual([]);
  });

  it("NFCで照合し、推定の分割に関係なく手動範囲を保つ", async () => {
    const text = row("か\u3099ま");
    const term = { ...entry("ガマ"), surface: "がま" };
    const first = await resolveReadings(text, 1, 0, [term], []);
    const next = await resolveReadings(
      text,
      1,
      0,
      [term],
      [],
      [{ start: 0, end: 1, reading: null, ambiguous: true }],
    );
    expect(first).toEqual([
      { start: 0, end: 3, reading: "ガマ", source: "このPDFの辞書" },
    ]);
    expect(next).toEqual(first);
    expect(withFurigana("がま", "ガマ")).toBe("がま（ガマ）");
    const position = await readingPosition(1, 0, text.text, 0, 3);
    expect(
      await resolveReadings(text, 1, 0, [{ ...term, position }], []),
    ).toMatchObject([
      { start: 0, end: 3, reading: "ガマ", source: "ここだけの修正" },
    ]);
  });

  it("送り仮名と括弧を保持する", () => {
    expect(withFurigana("読む", "よむ")).toBe("読（よ）む");
    expect(withFurigana("取り戻す", "とりもどす")).toBe(
      "取（と）り戻（もど）す",
    );
    expect(withFurigana("今日", "きょう")).toBe("今日（きょう）");
    expect(withFurigana("取る", "トル")).toBe("取（ト）る");
    expect(withFurigana("𠮷󠄀野", "よしの")).toBe("𠮷󠄀野（よしの）");
    expect(hasInlineReading("深淵(アビス)を", 2)).toBe(true);
    expect(hasInlineReading("深淵（説明文）を", 2)).toBe(false);
  });

  it("幾何位置の小字から親範囲を取り出し、離れた脚注は残す", () => {
    const layout = buildReadingLayout(
      [
        item("深淵を覗く", 40, 530, 18),
        item("しんえん", 42, 546, 8),
        item("・", 47, 550, 6),
        item("ちゅう", 38, 55, 7),
      ],
      new Map(),
      null,
    );
    expect(layout.paragraphs[0].ruby).toEqual([
      { start: 0, end: 2, reading: "しんえん", tagged: false },
    ]);
    expect(layout.hidden).toEqual(new Set([1]));
    expect(layout.paragraphs.some(({ text }) => text.includes("ちゅう"))).toBe(
      true,
    );
  });

  it("タグのRB、RT、RPをまとめ、元のカタカナを保つ", () => {
    const role = (role: string, id: string): StructTreeNode => ({
      role,
      children: [{ type: "content", id }],
    });
    const tree: StructTreeNode = {
      role: "Root",
      children: [
        {
          role: "Ruby",
          children: [role("RB", "a"), role("RT", "b"), role("RP", "c")],
        },
      ],
    };
    const layout = buildReadingLayout(
      [
        item("深淵", 40, 530, 18, "a"),
        item("アビス", 42, 550, 8, "b"),
        item("（", 34, 550, 8, "c"),
        item("を覗く", 76, 530, 18),
      ],
      new Map(),
      tree,
    );
    expect(layout.paragraphs[0].text).toBe("深淵を覗く");
    expect(layout.paragraphs[0].ruby).toEqual([
      { start: 0, end: 2, reading: "アビス", tagged: true },
    ]);
    expect(layout.hidden).toEqual(new Set([1, 2]));
  });
});
