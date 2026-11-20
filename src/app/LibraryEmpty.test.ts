import { expect, it } from "vitest";
import { emptyLibraryTitle } from "./LibraryEmpty";
import type { LibraryLocation } from "./useLibraryLocation";
const home: LibraryLocation = {
  source: null,
  includeSubfolders: false,
  collection: null,
  tag: null,
  libraryView: "all",
};
it("offers registration only on an empty home view", () => {
  expect(emptyLibraryTitle(home, "", false, false)).toBe(
    "ファイルのある場所を追加",
  );
  expect(emptyLibraryTitle(home, "", false, true)).toBe("ファイルはありません");
  expect(
    emptyLibraryTitle({ ...home, libraryView: "trash" }, "", false, false),
  ).toBe("ゴミ箱は空です");
  expect(emptyLibraryTitle(home, "Studio", false, true)).toBe(
    "「Studio」に一致するファイルはありません",
  );
});
