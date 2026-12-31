import { describe, it, expect } from "vitest";
import { constrainSelection, emptySelection, selectAt, isSelected } from "./selectionState";
import type { Selection } from "../generated/Selection";
import type { SearchRequest } from "../generated/SearchRequest";
const request: SearchRequest = {
  filter: { kind: "all", rules: [] },
  offset: 0,
  sort: "name",
  descending: false,
  seed: 0,
};
describe("大量画像の選択", () => {
  it("Ctrlで追加・解除し、通常クリックは単一選択に戻す", () => {
    let state = selectAt(
      emptySelection(),
      "a",
      0,
      { toggle: false, range: false },
      request,
    );
    state = selectAt(state, "b", 1, { toggle: true, range: false }, request);
    expect(isSelected(state.selection, "a", 0)).toBe(true);
    expect(isSelected(state.selection, "b", 1)).toBe(true);
    state = selectAt(state, "a", 0, { toggle: true, range: false }, request);
    expect(isSelected(state.selection, "a", 0)).toBe(false);
    state = selectAt(state, "c", 2, { toggle: false, range: false }, request);
    expect(state.selection).toEqual({ kind: "ids", ids: ["c"] });
  });
  it("ページ境界をまたぐShift選択をID一覧に展開しない", () => {
    let state = selectAt(
      emptySelection(),
      "edge",
      254,
      { toggle: false, range: false },
      request,
    );
    state = selectAt(
      state,
      "next-page",
      258,
      { toggle: false, range: true },
      request,
    );
    expect(state.selection.kind).toBe("query");
    expect(isSelected(state.selection, "middle", 256)).toBe(true);
    expect(isSelected(state.selection, "outside", 259)).toBe(false);
    if (state.selection.kind === "query")
      expect(state.selection.ranges).toEqual([{ start: 254, end: 258 }]);
  });
  it("10万件の全選択は条件と除外だけで保持する", () => {
    let state = {
      ...emptySelection(),
      selection: {
        kind: "query" as const,
        request,
        ranges: null,
        excluded: [],
        included: [],
      },
    };
    state = selectAt(
      state,
      "excluded",
      99999,
      { toggle: true, range: false },
      request,
    ) as typeof state;
    expect(isSelected(state.selection, "first", 0)).toBe(true);
    expect(isSelected(state.selection, "excluded", 99999)).toBe(false);
    expect(JSON.stringify(state).length).toBeLessThan(500);
    state = selectAt(
      state,
      "excluded",
      99999,
      { toggle: true, range: false },
      request,
    ) as typeof state;
    expect(isSelected(state.selection, "excluded", 99999)).toBe(true);
  });
  it("Ctrl+Shiftで範囲を追加し、重複する範囲をまとめる", () => {
    let state = selectAt(
      emptySelection(),
      "a",
      10,
      { toggle: false, range: false },
      request,
    );
    state = selectAt(state, "b", 20, { toggle: false, range: true }, request);
    state = selectAt(state, "c", 30, { toggle: true, range: true }, request);
    if (state.selection.kind !== "query") throw Error("範囲選択が必要です");
    expect(state.selection.ranges).toEqual([{ start: 10, end: 30 }]);
    expect(state.anchor).toBe(10);
  });
});

it("scopes the IDs sent to operations and leaves the underlying saved selection unchanged", () => {
  const saved: Selection = { kind: "frozen", key: "snapshot", included: ["added"], excluded: ["removed"] };
  const first = { kind: "directory", path: "C:/Drafts" } as const;
  const second = { kind: "tag", value: "review" } as const;
  expect(constrainSelection(saved, first)).toEqual({ ...saved, filter: first });
  expect(constrainSelection(saved, second)).toEqual({ ...saved, filter: second });
  expect(saved).not.toHaveProperty("filter");
  const explicit: Selection = { kind: "ids", ids: ["listed"] };
  expect(constrainSelection(explicit, first)).toEqual({ ...explicit, filter: first });
  expect(explicit).not.toHaveProperty("filter");
});
