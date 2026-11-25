import { expect, it } from "vitest";
import { matchingFields, matchExcerpt } from "./assetMatches";
it("matches normalized names, notes and tags and highlights the original glyphs", () => {
  expect(
    matchingFields(
      { name: "図版", tags: "Ｓｔｕｄｉｏ", note: "Studio 写真" },
      "studio",
    ),
  ).toEqual(["タグ", "メモ"]);
  expect(matchExcerpt("タグ ﾊﾟﾝ 写真", "パン")).toEqual([
    "タグ ",
    "ﾊﾟﾝ",
    " 写真",
  ]);
});
