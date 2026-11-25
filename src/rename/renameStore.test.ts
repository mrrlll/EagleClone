import { describe, expect, it } from "vitest";
import { useFolderAppearance } from "../explorer/folderAppearance";
import { useFolderCovers } from "../explorer/folderCovers";
import { useFolderSubfolders } from "../explorer/folderSubfolders";
import { followRenamedFolder, isUnder, movedPath } from "./renameStore";

describe("renamed folders", () => {
  it("matches the folder and what is inside it, not a sibling", () => {
    expect(isUnder(String.raw`C:\Art\Sub`, String.raw`C:\Art\Sub`)).toBe(true);
    expect(isUnder(String.raw`c:\art\sub\deep`, String.raw`C:\Art\Sub`)).toBe(
      true,
    );
    expect(isUnder(String.raw`C:\Art\Sub B`, String.raw`C:\Art\Sub`)).toBe(
      false,
    );
    expect(
      isUnder(String.raw`C:\Art\Subway`, String.raw`C:\Art\Sub\ `.trim()),
    ).toBe(false);
  });
  it("moves paths inside the renamed folder only", () => {
    expect(
      movedPath(
        String.raw`C:\Art\Sub\Deep`,
        String.raw`C:\Art\Sub`,
        String.raw`C:\Art\New`,
      ),
    ).toBe(String.raw`C:\Art\New\Deep`);
    expect(
      movedPath(
        String.raw`C:\Art\Other`,
        String.raw`C:\Art\Sub`,
        String.raw`C:\Art\New`,
      ),
    ).toBe(String.raw`C:\Art\Other`);
  });
  it("carries the per-folder settings over", () => {
    useFolderAppearance.setState({
      items: {
        [String.raw`C:\Art\Sub\Deep`]: { symbol: "star", color: "#f00" },
      },
    });
    useFolderCovers.setState({
      covers: {
        [String.raw`C:\Art\Sub`]: "cover",
        [String.raw`C:\Art\Sub B`]: "other",
      },
    });
    useFolderSubfolders.setState({
      recursive: { [String.raw`C:\Art\Sub`]: true },
    });
    followRenamedFolder(String.raw`C:\Art\Sub`, String.raw`C:\Art\New`);
    expect(Object.keys(useFolderAppearance.getState().items)).toEqual([
      String.raw`C:\Art\New\Deep`,
    ]);
    expect(useFolderCovers.getState().covers).toEqual({
      [String.raw`C:\Art\New`]: "cover",
      [String.raw`C:\Art\Sub B`]: "other",
    });
    expect(useFolderSubfolders.getState().recursive).toEqual({
      [String.raw`C:\Art\New`]: true,
    });
  });
});
