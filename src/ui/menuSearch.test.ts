import { describe, expect, it } from "vitest";
import { flattenMenuActions } from "./menuSearch";

describe("flattenMenuActions", () => {
  it("uses the palette label and joins submenus", () => {
    const run = () => {};
    const items = flattenMenuActions([
      {
        id: "popout",
        label: "別ウインドウで開く",
        paletteLabel: "選択したファイルを別ウインドウで開く",
        run,
      },
      { id: "rating", label: "評価", items: [{ id: "1", label: "★", run }] },
      { id: "off", label: "使えない", disabled: true, run },
    ]);
    expect(items.map((item) => item.label)).toEqual([
      "選択したファイルを別ウインドウで開く",
      "評価 › ★",
    ]);
  });
});
