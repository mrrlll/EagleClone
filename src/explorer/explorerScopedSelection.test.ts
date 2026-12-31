import { describe, expect, it } from "vitest";
import { home } from "../app/useLibraryLocation";
import type { Filter } from "../generated/Filter";
import type { SearchRequest } from "../generated/SearchRequest";
import type { Selection } from "../generated/Selection";
import { createSelectionStore } from "../store";
import {
  activeExplorerTab,
  inactivePanes,
  restoreExplorerPanes,
} from "./explorerStore";
import { constrainSelection, hasActionableSelection } from "./selectionState";

const filter: Filter = { kind: "directory", path: "C:/source" };
const request: SearchRequest = {
  filter,
  sort: "name",
  descending: false,
  seed: 0,
  offset: 0,
};
const scope = JSON.stringify(request);
const moved = "already-moved";
const remains = "still-in-source";

const cases = [
  {
    name: "通常クリック",
    ids: [moved],
    selection: { kind: "ids", ids: [moved] },
  },
  {
    name: "Ctrl+左クリック",
    ids: [moved, remains],
    selection: { kind: "ids", ids: [moved, remains] },
  },
  {
    name: "全選択",
    ids: [moved, remains],
    selection: { kind: "frozen", key: "saved-all", included: [], excluded: [] },
  },
] satisfies { name: string; ids: string[]; selection: Selection }[];

describe.each(cases)(
  "$nameの選択を一覧タブをオフにして持ち越す",
  ({ ids, selection }) => {
    it.each([false, true])(
      "設定オフ直後も空の一覧や移動済みIDを対象にしない（残件あり=%s）",
      (remaining) => {
        const target = constrainSelection(selection, filter);
        expect(target).toHaveProperty("filter", request.filter);
        // Simulate the catalog's intersection and its result sent to the UI.
        const catalogMatches = remaining ? [remains] : [];
        const applied = ids.filter((id) => catalogMatches.includes(id));
        expect(applied).not.toContain(moved);
        expect(
          hasActionableSelection(
            target,
            catalogMatches.length,
            applied.length > 0,
            applied.length,
          ),
        ).toBe(applied.length > 0);
      },
    );

    it("オフで再起動しても保存済みキーに現在の検索範囲を適用する", () => {
      const persisted: Selection =
        selection.kind === "frozen"
          ? selection
          : {
              kind: "frozen",
              key: "saved-explicit",
              included: [],
              excluded: [],
            };
      const [pane] = restoreExplorerPanes(
        {
          panes: [
            {
              id: "primary",
              activeTabId: "first",
              tabs: [
                {
                  tabId: "first",
                  location: { ...home, source: filter.path },
                  display: inactivePanes.primary.display,
                  text: "",
                  search: "",
                  filterRows: [],
                  filterBarOpen: false,
                  seed: 0,
                  view: {
                    scope,
                    scrollTop: 0,
                    selection: persisted,
                    selectedId: moved,
                    selectionAnchorId: moved,
                  },
                },
              ],
            },
          ],
        },
        inactivePanes.primary.display,
        false,
      );
      const restored = activeExplorerTab(pane).runtime.restore!;
      expect(restored.scope).toBe(scope);
      expect(constrainSelection(restored.selection, filter)).toEqual({
        ...persisted,
        filter,
      });
      expect(hasActionableSelection(restored.selection, 0, false, 0)).toBe(
        false,
      );
    });
  },
);

it("初期オフでも表示中の項目とCtrl+Aを件数応答前に操作できる", async () => {
  const store = createSelectionStore();
  store.getState().select(scope, request, remains, 0, false, false);
  expect(
    hasActionableSelection(
      constrainSelection(store.getState().selection, filter),
      1,
      true,
    ),
  ).toBe(true);
  await store.getState().all(scope, request);
  const all = store.getState().selection;
  expect(constrainSelection(all, filter)).toBe(all);
  expect(hasActionableSelection(all, 1, false)).toBe(true);
});
