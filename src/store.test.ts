import { beforeEach, it, expect } from "vitest";
import { createSelectionStore } from "./store";

const useSelectionStore = createSelectionStore();
import type { Selection } from "./generated/Selection";
import type { SearchRequest } from "./generated/SearchRequest";
const request: SearchRequest = {
  filter: { kind: "all", rules: [] },
  offset: 0,
  sort: "name",
  descending: false,
  seed: 0,
};
beforeEach(() => {
  useSelectionStore.getState().setScope("test");
  useSelectionStore.getState().clear();
});
it("範囲の応答を待つ間は更新を保留し、サーバーの確定IDを採用する", async () => {
  const s = useSelectionStore.getState();
  s.select("test", request, "anchor", 254, false, false);
  let resolve!: (s: Selection) => void;
  const response = new Promise<Selection>((r) => (resolve = r));
  const work = useSelectionStore
    .getState()
    .range("test", request, "end", 258, false, () => response);
  expect(useSelectionStore.getState().pending).toBe(true);
  resolve({ kind: "ids", ids: ["anchor", "middle", "end"] });
  await work;
  expect(useSelectionStore.getState().selection).toEqual({
    kind: "ids",
    ids: ["anchor", "middle", "end"],
  });
  expect(useSelectionStore.getState().pending).toBe(false);
});
it("表示条件を変えた後の古い範囲応答は新しい選択を上書きしない", async () => {
  useSelectionStore
    .getState()
    .select("test", request, "anchor", 0, false, false);
  let resolve!: (s: Selection) => void;
  const response = new Promise<Selection>((r) => (resolve = r));
  const work = useSelectionStore
    .getState()
    .range("test", request, "end", 8, false, () => response);
  useSelectionStore.getState().setScope("other");
  useSelectionStore.getState().select("other", request, "new", 0, false, false);
  resolve({ kind: "ids", ids: ["anchor", "end"] });
  await work;
  expect(useSelectionStore.getState().selection).toEqual({
    kind: "ids",
    ids: ["new"],
  });
  expect(useSelectionStore.getState().pending).toBe(false);
});
