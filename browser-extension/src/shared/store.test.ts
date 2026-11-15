import { expect, it } from "vitest";
import {
  cleanTarget,
  describe,
  folderPath,
  folderTree,
  remember,
} from "./store";

const folders = [
  { id: "c", name: "人物", parent_id: "a" },
  { id: "a", name: "作品", parent_id: null },
  { id: "b", name: "背景", parent_id: null },
  { id: "d", name: "迷子", parent_id: "消えた親" },
];

it("フォルダを木の順に並べ、親の名前つきで表す", () => {
  expect(folderTree(folders).map((r) => [r.folder.name, r.depth])).toEqual([
    ["作品", 0],
    ["人物", 1],
    ["背景", 0],
    ["迷子", 0],
  ]);
  expect(folderPath("c", folders)).toBe("作品 / 人物");
  expect(describe({ folders: [], tags: [] }, folders)).toBe("インポート");
  expect(describe({ folders: ["c", "b"], tags: ["参考"] }, folders)).toBe(
    "作品 / 人物、背景・#参考",
  );
});

it("保存先の重複や不正なタグを取り除き、最近のフォルダは8件まで新しい順", () => {
  expect(
    cleanTarget({
      folders: ["a", "a", 3 as never],
      tags: [" 色 ", "a,b", "色", ""],
    }),
  ).toEqual({ folders: ["a"], tags: ["色"] });
  expect(
    remember(["a", "b", "c", "d", "e", "f", "g", "h"], ["z", "c"]),
  ).toEqual(["z", "c", "a", "b", "d", "e", "f", "g"]);
});
