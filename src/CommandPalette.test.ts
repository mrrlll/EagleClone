import { describe, expect, it, vi } from "vitest";
import { isCommandPaletteShortcut, paletteMatches } from "./CommandPalette";
import {
  flattenMenuActions,
  matchesMenuItem,
  runMenuAction,
} from "./menuSearch";

describe("コマンドパレット", () => {
  it("名前と階層・分類を検索し、名前の完全一致を先頭に置く", () => {
    const run = vi.fn();
    const items = [
      { id: "folder", label: "基礎資料", detail: "D:\\画像\\基礎資料", run },
      { id: "tag", label: "資料", detail: "タグ", run },
      { id: "smart", label: "資料写真", detail: "スマートフォルダ", run },
      { id: "plugin", label: "SVG コードをコピー", run },
    ];
    expect(paletteMatches(items, "資料").map((item) => item.id)).toEqual([
      "tag",
      "folder",
      "smart",
    ]);
    expect(paletteMatches(items, "画像 基礎")).toEqual([items[0]]);
    expect(paletteMatches(items, "スマートフォルダ 写真")).toEqual([items[2]]);
    expect(paletteMatches(items, "ｓｖｇ コピー")).toEqual([items[3]]);
  });

  it("右クリックメニューの有効な子項目を同じ操作につなぐ", () => {
    const run = vi.fn();
    const onError = vi.fn();
    const menu = {
      id: "plugins",
      label: "プラグイン",
      items: [
        { id: "copy", label: "SVG コピー", run },
        { id: "export", label: "エクスポート", run, disabled: true },
      ],
    };
    expect(matchesMenuItem(menu, "ｓｖｇ")).toBe(true);
    const actions = flattenMenuActions([menu]);
    expect(actions).toHaveLength(1);
    expect(actions[0].label).toBe("プラグイン › SVG コピー");
    runMenuAction(actions[0], onError);
    expect(run).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("Ctrl+K だけで起動し、IME 入力・キーリピート・他の修飾キーを尊重する", () => {
    const event = {
      key: "k",
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      isComposing: false,
      repeat: false,
      defaultPrevented: false,
    };
    expect(isCommandPaletteShortcut(event)).toBe(true);
    for (const key of [
      "shiftKey",
      "altKey",
      "metaKey",
      "isComposing",
      "repeat",
      "defaultPrevented",
    ] as const) {
      expect(isCommandPaletteShortcut({ ...event, [key]: true })).toBe(false);
    }
    expect(isCommandPaletteShortcut({ ...event, key: "," })).toBe(false);
    expect(isCommandPaletteShortcut({ ...event, ctrlKey: false })).toBe(false);
  });
});

it("searches alternate kana and prioritizes recent items within each match tier", () => {
  const run = vi.fn();
  const first = { id: "a", label: "タグを開く", run };
  const recent = { id: "b", label: "タグを追加", run };
  const key = JSON.stringify([recent.id, recent.label, null]);
  expect(paletteMatches([first, recent], "たぐ", [key])).toEqual([
    recent,
    first,
  ]);
  expect(matchesMenuItem(recent, "たぐ")).toBe(true);
});
