import { expect, it } from "vitest";
import { mergeThumbnails } from "./jobUpdates";

it("merges the current thumbnail without replacing unrelated or renamed assets", () => {
  const first = {
    id: "a",
    path: "a.png",
    width: 0,
    height: 0,
    duration_ms: null,
    thumbnail: null,
    annotation_match: true,
  };
  const second = { ...first, id: "b", path: "b.png" };
  const updates = new Map([
    ["a", { ...first, width: 32, height: 24, thumbnail: "cached.png" }],
    ["b", { ...second, path: "old.png", thumbnail: "old-cache.png" }],
  ]);
  const merged = mergeThumbnails([first, second], updates);
  expect(merged[0]).toMatchObject({
    thumbnail: "cached.png",
    annotation_match: true,
  });
  expect(merged[1]).toBe(second);
  expect(mergeThumbnails(merged, updates)).toBe(merged);
});
