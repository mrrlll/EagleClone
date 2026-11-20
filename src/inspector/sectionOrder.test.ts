import { describe, expect, it } from "vitest";
import { moveSection, visibleOrder } from "./sectionOrder";

describe("インスペクタの項目順", () => {
  it("既存の順を保ち、新しい節とプラグインを末尾に加える", () => {
    expect(
      visibleOrder(
        [
          ["note", "メモ"],
          ["info", "情報"],
          ["plugin:svg", "SVG"],
        ],
        ["info", "missing", "info"],
      ),
    ).toEqual([
      ["info", "情報"],
      ["note", "メモ"],
      ["plugin:svg", "SVG"],
    ]);
  });

  it("見出しを指定した位置へ移す", () => {
    expect(moveSection(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(moveSection(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
  });
});
