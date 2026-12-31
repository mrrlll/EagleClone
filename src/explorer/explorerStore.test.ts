import { beforeEach, describe, expect, it, vi } from "vitest";
import { home } from "../app/useLibraryLocation";
import type { Selection } from "../generated/Selection";
import type { Collection } from "../generated/Collection";
import { reconcileExplorerCollections } from "./reconcileExplorerCollections";
import type { SearchRequest } from "../generated/SearchRequest";
import {
  activeExplorerTab,
  inactivePanes,
  restoreExplorerPanes,
  useExplorerStore,
} from "./explorerStore";

const display = inactivePanes.primary.display;
const request: SearchRequest = {
  filter: { kind: "all", rules: [] },
  sort: "name",
  descending: false,
  seed: 42,
  offset: 0,
};

function resetPanes() {
  const panes = restoreExplorerPanes(
    { panes: [{ id: "primary", location: home, display }] },
    display,
    false,
  );
  useExplorerStore.setState({ panes, split: null, activePaneId: "primary" });
}

const active = () => activeExplorerTab(useExplorerStore.getState().panes[0]);
const state = () => useExplorerStore.getState();

beforeEach(resetPanes);

describe("explorer tab state", () => {
  it("migrates the saved location and display of each legacy slot into its first tab", () => {
    const location = { ...home, source: "C:/assets" };
    const panes = restoreExplorerPanes(
      {
        panes: [
          { id: "primary", location, display: { ...display, view: "list" } },
          { id: "secondary", location: { ...home, tag: "仕事" } },
        ],
      },
      display,
      false,
    );
    expect(panes.map((slot) => slot.tabs.length)).toEqual([1, 1]);
    expect(activeExplorerTab(panes[0])).toMatchObject({
      location,
      display: { view: "list" },
    });
    expect(activeExplorerTab(panes[1]).location.tag).toBe("仕事");
    expect(activeExplorerTab(panes[0]).tabId).not.toBe(
      activeExplorerTab(panes[1]).tabId,
    );
  });

  it("restores order and the active ID when places share a name", () => {
    const tabs = ["one", "two"].map((tabId) => ({
      tabId,
      location: { ...home, source: "C:/assets" },
      display,
      text: tabId,
      search: tabId,
      filterRows: [],
      filterBarOpen: false,
      seed: 42,
    }));
    const [slot] = restoreExplorerPanes(
      {
        panes: [{ id: "primary", tabs, activeTabId: "two" }],
      },
      display,
      false,
    );
    expect(slot.tabs.map((tab) => tab.tabId)).toEqual(["one", "two"]);
    expect(activeExplorerTab(slot).text).toBe("two");
  });

  it("preserves selection when switching and copies search without sharing history or selection", () => {
    const first = active();
    first.selection
      .getState()
      .select("filter", request, "one", 0, false, false);
    state().updateTab("primary", first.tabId, {
      text: "eagle",
      search: "eagle",
    });
    const duplicate = state().duplicateTab("primary", first.tabId)!;
    const second = active();
    expect(second.text).toBe("eagle");
    expect(second.history).not.toBe(first.history);
    expect(second.selection).not.toBe(first.selection);
    second.selection.getState().clear();
    state().updateTab("primary", duplicate, { text: "different" });
    state().activateTab("primary", first.tabId);
    expect(active().text).toBe("eagle");
    expect(active().selection.getState().selection).toEqual({
      kind: "ids",
      ids: ["one"],
    });
  });

  it("keeps another slot's tabs when its last neighbor closes and keeps one tab in a single slot", () => {
    const first = active().tabId;
    const tab = state().openTab("primary")!;
    const second = state().splitAt("primary", "right", home)!;
    const [firstSlot, secondSlot] = state().panes;
    state().moveTab("primary", tab, first);
    expect(state().panes[0].tabs.map((entry) => entry.tabId)).toEqual([
      tab,
      first,
    ]);
    expect(state().closeTabs(second, [secondSlot.activeTabId])).toBe("primary");
    expect(state().split).toBeNull();
    state().closeTabs("primary", [first]);
    expect(
      state().closeTabs("primary", [firstSlot.activeTabId]),
    ).toBeUndefined();
    expect(active().tabId).toBe(tab);
  });

  it("shares an in-flight snapshot with a duplicate after the original is closed", async () => {
    const first = active();
    let finish!: (selection: Selection) => void;
    const freeze = vi.fn(
      () =>
        new Promise<Selection>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = first.selection.getState().all("filter", request, freeze);
    expect(freeze).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "query" }),
    );
    state().duplicateTab("primary", first.tabId);
    state().closeTabs("primary", [first.tabId]);
    const frozen: Selection = {
      kind: "frozen",
      key: "fixed",
      included: [],
      excluded: [],
    };
    finish(frozen);
    await pending;
    expect(active().selection.getState().selection).toEqual(frozen);
    expect(active().selection.getState().pending).toBe(false);
  });

  it("ignores a delayed select-all response after a newer selection", async () => {
    const store = active().selection;
    let finish!: (selection: Selection) => void;
    const pending = store.getState().all(
      "filter",
      request,
      () =>
        new Promise<Selection>((resolve) => {
          finish = resolve;
        }),
    );
    store.getState().select("filter", request, "later", 42, false, false);
    finish({ kind: "frozen", key: "stale", included: [], excluded: [] });
    await pending;
    expect(store.getState().stable).toEqual({ kind: "ids", ids: ["later"] });
  });
  it("preserves a delayed Shift range in the duplicate after closing the original", async () => {
    const first = active();
    first.selection
      .getState()
      .select("filter", request, "from-250", 250, false, false);
    let complete!: (value: Selection) => void;
    const resolveRange = vi.fn(
      () =>
        new Promise<Selection>((resolve) => {
          complete = resolve;
        }),
    );
    const pending = first.selection
      .getState()
      .range("filter", request, "to-370", 370, false, resolveRange);
    const duplicateId = state().duplicateTab("primary", first.tabId);
    state().closeTabs("primary", [first.tabId]);
    const frozen: Selection = {
      kind: "frozen",
      key: "range",
      excluded: [],
      included: [],
    };
    complete(frozen);
    await pending;
    expect(active().tabId).toBe(duplicateId);
    expect(active().selection.getState()).toMatchObject({
      stable: frozen,
      selection: frozen,
      anchor: 250,
      anchorId: "from-250",
      pending: false,
    });
  });

  it("refreshes changed smart folders in inactive, duplicate, split and historical locations", () => {
    const old: Collection = {
      id: "smart",
      name: "Before",
      parent_id: null,
      filter: { kind: "text", value: "old" },
    };
    const first = active();
    const tabId = state().openTab("primary", { ...home, collection: old })!;
    const duplicate = state().duplicateTab("primary", tabId)!;
    state().activateTab("primary", first.tabId);
    state().splitAt("primary", "right", { ...home, collection: old });
    const firstHistory = first.history.getState();
    first.history.setState({
      entries: [
        ...firstHistory.entries,
        { key: "visited", location: { ...home, collection: old } },
      ],
    });

    const renamed: Collection = { ...old, name: "Renamed" };
    const revised: Collection = {
      ...renamed,
      filter: { kind: "tag", value: "filtered" },
    };
    const get = (tabId: string) =>
      state().panes[0].tabs.find((tab) => tab.tabId === tabId)!;
    const list = () => [
      get(tabId),
      get(duplicate),
      activeExplorerTab(state().panes[1]),
    ];
    for (const tab of list())
      tab.selection
        .getState()
        .select("filter", request, "selected", 3, false, false);

    reconcileExplorerCollections([renamed]);
    expect(list().map((tab) => tab.location.collection?.name)).toEqual([
      "Renamed",
      "Renamed",
      "Renamed",
    ]);
    for (const tab of list())
      expect(tab.selection.getState().stable).toEqual({
        kind: "ids",
        ids: ["selected"],
      });
    reconcileExplorerCollections([revised]);
    expect(
      list().every((tab) => tab.location.collection?.filter === revised.filter),
    ).toBe(true);
    expect(first.history.getState().entries[1].location.collection).toEqual(
      revised,
    );
    expect(list().map((tab) => tab.selection.getState().stable)).toEqual([
      { kind: "ids", ids: [] },
      { kind: "ids", ids: [] },
      { kind: "ids", ids: [] },
    ]);

    reconcileExplorerCollections([]);
    expect(list().every((tab) => tab.location === home)).toBe(true);
    expect(first.history.getState().entries).toHaveLength(1);
    expect(state().panes[0].activeTabId).toBe(first.tabId);
  });
});
