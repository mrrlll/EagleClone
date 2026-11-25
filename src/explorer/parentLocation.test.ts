import { describe, expect, it } from "vitest";
import { parentTarget } from "./parentLocation";
import type { LibraryLocation } from "../app/useLibraryLocation";

// Written with "/" so the Windows separators need no escaping.
const w = (path: string) => path.split("/").join(String.fromCharCode(92));
const base: LibraryLocation = {
  source: null,
  includeSubfolders: false,
  collection: null,
  tag: null,
  libraryView: "all",
};
const roots = [{ path: w("C:/Pics") }];
const col = (id: string, parent_id: string | null) => ({
  id,
  name: id,
  parent_id,
  filter: null,
});

describe("parentTarget", () => {
  it("goes up from a nested folder", () => {
    expect(
      parentTarget({ ...base, source: w("C:/Pics/a/b") }, roots, []),
    ).toEqual({
      kind: "folder",
      path: w("C:/Pics/a"),
      child: w("C:/Pics/a/b"),
    });
  });
  it("stops at a registered root, ignoring case and a trailing separator", () => {
    expect(
      parentTarget({ ...base, source: w("c:/pics/") }, roots, []),
    ).toBeNull();
  });
  it("is null outside any root and for non-folder views", () => {
    expect(
      parentTarget({ ...base, source: w("D:/x/y") }, roots, []),
    ).toBeNull();
    expect(parentTarget(base, roots, [])).toBeNull();
    expect(
      parentTarget({ ...base, libraryView: "untagged" }, roots, []),
    ).toBeNull();
  });
  it("follows collection parents", () => {
    const list = [col("p", null), col("c", "p")];
    expect(parentTarget({ ...base, collection: list[1] }, roots, list)).toEqual(
      { kind: "collection", collection: list[0] },
    );
    expect(
      parentTarget({ ...base, collection: list[0] }, roots, list),
    ).toBeNull();
  });
});
