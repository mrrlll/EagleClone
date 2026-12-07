import { expect, it } from "vitest";
import { matchingFields, matchExcerpt } from "./assetMatches";
import { searchTerms, searchTextFilter } from "./searchTerms";
it("matches normalized names, notes and tags and highlights the original glyphs", () => {
  expect(
    matchingFields(
      { name: "図版", tags: "Ｓｔｕｄｉｏ", note: "Studio 写真" },
      "studio",
    ),
  ).toEqual(["タグ", "メモ"]);
  expect(matchExcerpt("タグ ﾊﾟﾝ 写真", "パン")).toEqual([
    { text: "タグ ", match: false },
    { text: "ﾊﾟﾝ", match: true },
    { text: " 写真", match: false },
  ]);
});

it("splits full-width whitespace while keeping quoted phrases together", () => {
  const terms = searchTerms('001　"夕焼け 背景" 夕焼け');
  expect(terms).toEqual(["001", "夕焼け 背景", "夕焼け"]);
  expect(searchTextFilter(terms)).toEqual({
    kind: "all",
    rules: terms.map((value) => ({ kind: "text", value })),
  });
  expect(matchExcerpt("夕焼け-001.svg", "001　夕焼け")).toEqual([
    { text: "夕焼け", match: true },
    { text: "-", match: false },
    { text: "001", match: true },
    { text: ".svg", match: false },
  ]);
});
