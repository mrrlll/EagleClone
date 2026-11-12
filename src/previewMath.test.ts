import { describe, it, expect } from "vitest";
import { fitScale, zoomAt } from "./previewMath";
describe("画像の表示倍率", () => {
  it("大きい画像を余白込みで収め、小さい画像は拡大しない", () => {
    expect(
      fitScale({ width: 4000, height: 2000 }, { width: 1032, height: 632 }),
    ).toBe(0.25);
    expect(
      fitScale({ width: 40, height: 20 }, { width: 1032, height: 632 }),
    ).toBe(1);
  });
  it("カーソル直下の画像位置を維持する", () => {
    const before = { scale: 0.5, x: 20, y: -10 };
    const after = zoomAt(before, 2, { x: 120, y: 40 });
    expect(after).toEqual({ scale: 1, x: -80, y: -60 });
    expect((120 - after.x) / after.scale).toBe((120 - before.x) / before.scale);
    expect((40 - after.y) / after.scale).toBe((40 - before.y) / before.scale);
  });
  it("ズーム上限・下限でも有限の表示座標を保つ", () => {
    expect(
      zoomAt({ scale: 16, x: 0, y: 0 }, 100, { x: 100, y: 200 }).scale,
    ).toBe(32);
    expect(
      zoomAt({ scale: 0.01, x: 0, y: 0 }, 0.001, { x: 100, y: 200 }).scale,
    ).toBe(0.001);
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, NaN, { x: 0, y: 0 })).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });
});
