import { describe, expect, it } from "vitest";
import { textRuns, type TextRun } from "./pdfTextRuns";

// A browser font with full-width kana: every character 1 em, space 0.25 em.
const measure = (text: string) =>
  [...text].reduce((sum, char) => sum + (char === " " ? 0.25 : 1), 0);

/** Where each character starts once the runs are applied (PDF units). */
function layout(str: string, length: number, runs: TextRun[] | null) {
  const toPdf = length / measure(str);
  const starts: number[] = [];
  let x = 0;
  let from = 0;
  for (const { end, spacing } of runs ?? [{ end: str.length, spacing: 0 }]) {
    for (const char of str.slice(from, end)) {
      starts.push(x);
      x += (measure(char) + spacing) * toPdf;
    }
    from = end;
  }
  return starts;
}

describe("textRuns", () => {
  it("leaves items alone when the browser font agrees", () => {
    expect(textRuns("あいう", [0, 10, 20], 30, 10, measure)).toBeNull();
  });

  it("follows proportional advances within the tolerance", () => {
    const str = "少女はゆっくりと";
    const widths = [10, 10, 9, 8.6, 6.7, 6.5, 9.5, 9.4];
    const offsets = widths.map((_, i) =>
      widths.slice(0, i).reduce((a, b) => a + b, 0),
    );
    const length = widths.reduce((a, b) => a + b, 0);
    const runs = textRuns(str, offsets, length, 10, measure);
    expect(runs).not.toBeNull();
    expect(runs!.at(-1)!.end).toBe(str.length);
    const errors = layout(str, length, runs).map((x, i) => x - offsets[i]);
    expect(Math.max(...errors.map(Math.abs))).toBeLessThanOrEqual(0.6 + 1e-6);
    // Without runs, the drift is larger than half a point here.
    const plain = layout(str, length, null).map((x, i) => x - offsets[i]);
    expect(Math.max(...plain.map(Math.abs))).toBeGreaterThan(1.5);
  });

  it("keeps surrogate pairs in one run", () => {
    const str = "𠮷野家";
    const runs = textRuns(str, [0, 0, 6, 16], 26, 10, measure);
    expect(runs?.every(({ end }) => end !== 1)).toBe(true);
  });

  it("ignores items without usable offsets", () => {
    expect(textRuns("あい", undefined, 20, 10, measure)).toBeNull();
    expect(textRuns("あい", [0], 20, 10, measure)).toBeNull();
    expect(textRuns("あい", [5, 1], 20, 10, measure)).toBeNull();
    expect(textRuns("あい", [0, 30], 20, 10, measure)).toBeNull();
  });
});
