import { beforeEach, describe, expect, it } from "vitest";
import {
  collectionAncestors,
  pathAncestors,
  resolveAppearance,
  useFolderAppearance,
} from "./folderAppearance";

const red = { symbol: "star", color: "#f06d6d" } as const;
const blue = { symbol: "folder", color: "#6baee8" } as const;

describe("folder appearance for subfolders", () => {
  beforeEach(() => useFolderAppearance.setState({ items: {} }));

  it("lists the folders above a path, nearest first", () => {
    expect(pathAncestors(String.raw`C:\Refs\Child\Deep`)).toEqual([
      String.raw`C:\Refs\Child`,
      String.raw`C:\Refs`,
      "C:\\",
    ]);
    expect(pathAncestors("C:\\")).toEqual([]);
  });

  it("takes the nearest folder above set for its subfolders", () => {
    const items = {
      [String.raw`C:\Refs`]: { ...red, subfolders: true },
      [String.raw`C:\Refs\Child`]: { ...blue, subfolders: false },
    };
    // Child has its own; Deep skips Child (itself only) and takes Refs.
    expect(resolveAppearance(items, String.raw`C:\Refs\Child`)).toBe(
      items[String.raw`C:\Refs\Child`],
    );
    expect(
      resolveAppearance(items, String.raw`C:\refs\child\Deep`)?.color,
    ).toBe(red.color);
    // Set for itself only (or saved before the option): nothing below follows.
    expect(
      resolveAppearance({ [String.raw`C:\Refs`]: red }, String.raw`C:\Refs\X`),
    ).toBeUndefined();
  });

  it("follows the collection tree", () => {
    const list = [
      { id: "a", parent_id: null },
      { id: "b", parent_id: "a" },
      { id: "c", parent_id: "b" },
    ];
    expect(collectionAncestors("c", list)).toEqual([
      "collection:b",
      "collection:a",
    ]);
    const items = { "collection:a": { ...red, subfolders: true } };
    expect(
      resolveAppearance(items, "collection:c", collectionAncestors("c", list))
        ?.color,
    ).toBe(red.color);
  });

  it("clears the subfolders' own when set with them", () => {
    useFolderAppearance.setState({
      items: {
        [String.raw`C:\Refs\Child`]: blue,
        [String.raw`C:\Other`]: blue,
      },
    });
    useFolderAppearance
      .getState()
      .set(String.raw`C:\Refs`, { ...red, subfolders: true }, (key) =>
        key.startsWith("C:\\Refs\\"),
      );
    expect(Object.keys(useFolderAppearance.getState().items).sort()).toEqual([
      String.raw`C:\Other`,
      String.raw`C:\Refs`,
    ]);
  });
});
