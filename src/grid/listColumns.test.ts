import { describe, expect, it } from "vitest";
import {
  listTemplate,
  readListColumns,
  visibleListColumns,
} from "./listColumns";
import type { MediaKind } from "../generated/MediaKind";

const files = (...kinds: MediaKind[]) => kinds.map((kind) => ({ kind }));
const keys = (...args: Parameters<typeof visibleListColumns>) =>
  visibleListColumns(...args).map((column) => column.key);

describe("visibleListColumns", () => {
  it("shows 解像度 for pictures and 長さ for sound by default", () => {
    expect(keys(undefined, files("image"))).toEqual([
      "dimensions",
      "extension",
      "size",
      "added",
    ]);
    expect(keys(undefined, files("audio"))).toEqual([
      "duration",
      "extension",
      "size",
      "added",
    ]);
    expect(keys(undefined, files("image", "video"))).toEqual([
      "dimensions",
      "duration",
      "extension",
      "size",
      "added",
    ]);
    expect(keys(undefined, files("document"))).toEqual([
      "extension",
      "size",
      "added",
    ]);
    expect(keys(undefined, [])).toEqual([
      "dimensions",
      "extension",
      "size",
      "added",
    ]);
  });

  it("keeps the viewer's choice over the file kinds", () => {
    expect(
      keys(
        { shown: { dimensions: true, rating: true, added: false } },
        files("audio"),
      ),
    ).toEqual(["dimensions", "duration", "extension", "size", "rating"]);
  });
});

describe("readListColumns", () => {
  it("keeps known columns and clamps widths", () => {
    expect(
      readListColumns({
        shown: { tags: true, nope: true, size: "yes" },
        widths: { tags: 2000, size: 10, name: 300, added: Number.NaN },
      }),
    ).toEqual({ shown: { tags: true }, widths: { tags: 600, size: 48 } });
    expect(readListColumns(null)).toBeUndefined();
  });
});

describe("listTemplate", () => {
  it("gives the name the rest of the row", () => {
    const settings = { widths: { size: 120 } };
    expect(
      listTemplate(settings, visibleListColumns(settings, files("audio")), 32),
    ).toBe("44px minmax(110px, 1fr) 70px 58px 120px 142px");
  });
});
