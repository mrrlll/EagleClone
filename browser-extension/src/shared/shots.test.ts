import { expect, it } from "vitest";
import { MAX_SIDE, fit, piece, stops } from "./shots";

const page = {
  width: 1200,
  height: 3000,
  viewportWidth: 1200,
  viewportHeight: 800,
  scrollX: 0,
  scrollY: 0,
};

it("ページ全体は表示の高さずつスクロールし、最後はページの下端に合わせる", () => {
  const region = { x: 0, y: 0, width: 1200, height: 3000 };
  expect(stops(region, page)).toEqual([0, 800, 1600, 2200]);
  // A region inside one view needs a single stop.
  expect(stops({ x: 0, y: 900, width: 100, height: 300 }, page)).toEqual([900]);
});

it("各撮影から必要な部分だけを、重ならないように貼り合わせる", () => {
  const region = { x: 0, y: 0, width: 1200, height: 3000 };
  const scale = 2;
  const viewport = { width: 1200, height: 800 };
  const parts = stops(region, page).map((y) =>
    piece(region, { x: 0, y }, viewport, scale),
  );
  // The last stop (2200) overlaps the previous one; only 2400–3000 is new
  // after 0–2400, but drawing 2200–3000 again lands in the same place.
  expect(parts.map((p) => [p!.sy, p!.dy, p!.sh])).toEqual([
    [0, 0, 1600],
    [0, 1600, 1600],
    [0, 3200, 1600],
    [0, 4400, 1600],
  ]);
  const covered = Math.max(...parts.map((p) => p!.dy + p!.sh));
  expect(covered).toBe(3000 * scale);
});

it("範囲の切り抜きは表示位置からの位置に直し、範囲外の撮影は使わない", () => {
  const region = { x: 100, y: 1000, width: 300, height: 200 };
  expect(
    piece(region, { x: 0, y: 900 }, { width: 1200, height: 800 }, 1.5),
  ).toEqual({
    sx: 150,
    sy: 150,
    sw: 450,
    sh: 300,
    dx: 0,
    dy: 0,
  });
  expect(
    piece(region, { x: 0, y: 0 }, { width: 1200, height: 800 }, 1),
  ).toBeNull();
});

it("大きすぎる範囲はキャンバスに収まる高さで切り詰める", () => {
  const tall = { ...page, height: 100_000 };
  const { region, clipped } = fit(
    { x: 0, y: 0, width: 1200, height: 100_000 },
    tall,
    2,
  );
  expect(clipped).toBe(true);
  expect(region.height * 2).toBeLessThanOrEqual(MAX_SIDE);
  const small = fit({ x: 10, y: 10, width: 300, height: 200 }, page, 2);
  expect(small).toEqual({
    region: { x: 10, y: 10, width: 300, height: 200 },
    clipped: false,
  });
});
