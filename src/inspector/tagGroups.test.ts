import { describe, expect, it } from "vitest";
import { tagGroups } from "./tagGroups";

describe("選択全体のタグ", () => {
  it("全件にあるタグと一部にあるタグを分ける", () => {
    expect(tagGroups({ red: 3, green: 1, blue: 2 }, 3)).toEqual({
      common: ["red"],
      partial: [
        ["blue", 2],
        ["green", 1],
      ],
    });
  });

  it("選択が空ならタグを表示しない", () => {
    expect(tagGroups({}, 0)).toEqual({ common: [], partial: [] });
  });
});
