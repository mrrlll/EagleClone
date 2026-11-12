import { describe, expect, it } from "vitest";
import { layoutMasonry, masonryNeighbor } from "./masonry";

describe("aspect-ratio tiles", () => {
  const images = [
    { width: 1200, height: 300 },
    { width: 300, height: 900 },
    { width: 600, height: 600 },
    { width: 800, height: 500 },
    { width: 400, height: 1200 },
    { width: 1600, height: 400 },
  ];
  it("keeps image order, fits the canvas and never overlaps a column", () => {
    const layout = layoutMasonry(
      Array.from({ length: 10_000 }, (_, i) => images[i % images.length]),
      1024,
      170,
    );
    expect(layout.cells).toHaveLength(10_000);
    for (const [index, cell] of layout.cells.entries()) {
      expect(cell.index).toBe(index);
      expect(cell.left).toBeGreaterThanOrEqual(0);
      expect(cell.left + cell.width).toBeLessThanOrEqual(1024.000001);
      expect(cell.top + cell.height).toBeLessThanOrEqual(
        layout.height + 0.000001,
      );
    }
    for (let lane = 0; lane < layout.columns; lane++) {
      const cells = layout.cells.filter((cell) => cell.lane === lane);
      for (let i = 1; i < cells.length; i++) {
        expect(cells[i].top).toBeGreaterThanOrEqual(
          cells[i - 1].top + cells[i - 1].height + 15.999999,
        );
      }
    }
  });
  it("preserves ordinary image ratios and bounds extreme or unknown frames", () => {
    const layout = layoutMasonry(
      [
        ...images,
        { width: 0, height: 0 },
        { width: Infinity, height: 1 },
        { width: 1, height: 100000 },
        { width: 100000, height: 1 },
      ],
      900,
      170,
    );
    for (const [index, image] of images.entries()) {
      const cell = layout.cells[index];
      expect((cell.width - 12) / cell.imageHeight).toBeCloseTo(
        image.width / image.height,
      );
    }
    for (const cell of layout.cells) {
      expect(Number.isFinite(cell.imageHeight)).toBe(true);
      expect(cell.imageHeight).toBeGreaterThan(0);
      expect(cell.imageHeight).toBeLessThanOrEqual(cell.width * 4);
    }
  });
  it("reflows without losing or duplicating images when the size or panel width changes", () => {
    const data = Array.from(
      { length: 256 },
      (_, i) => images[i % images.length],
    );
    const initial = layoutMasonry(data, 1000, 100);
    const larger = layoutMasonry(data, 1000, 280);
    const narrow = layoutMasonry(data, 320, 170);
    expect(initial.columns).toBeGreaterThan(larger.columns);
    expect(larger.cells[0].width).toBeGreaterThan(initial.cells[0].width);
    expect(narrow.columns).toBe(1);
    expect(larger.cells.map((c) => c.index)).toEqual(
      initial.cells.map((c) => c.index),
    );
    expect(narrow.height).toBeGreaterThan(initial.height);
  });
  it("moves up and down in the same physical column and exposes page boundaries", () => {
    const layout = layoutMasonry([...images, ...images, ...images], 800, 170);
    for (const cell of layout.cells) {
      const next = masonryNeighbor(layout, cell.index, 1);
      if (next === layout.cells.length) continue;
      expect(layout.cells[next].lane).toBe(cell.lane);
      expect(layout.cells[next].top).toBeGreaterThan(cell.top);
      expect(masonryNeighbor(layout, next, -1)).toBe(cell.index);
    }
    expect(masonryNeighbor(layout, 0, -1)).toBe(-1);
    expect(masonryNeighbor(layout, layout.cells.length - 1, 1)).toBe(
      layout.cells.length,
    );
  });
  it("handles an empty or temporarily narrow canvas without negative dimensions", () => {
    expect(layoutMasonry([], 0, 170).height).toBe(0);
    const layout = layoutMasonry(images, 1, NaN);
    expect(layout.columns).toBe(1);
    expect(
      layout.cells.every((cell) => cell.width === 1 && cell.imageHeight > 0),
    ).toBe(true);
  });
});
