import { isSelected } from "./selectionState";
import { expect, it, vi } from "vitest";
import { home } from "../app/useLibraryLocation";
import type { SearchRequest } from "../generated/SearchRequest";
import type { Selection } from "../generated/Selection";
import { defaultSettings, useSettings } from "../settings/settingsStore";
import {
  activeExplorerTab,
  flushExplorerTabs,
  freezeCarriedExplorerSelections,
  initializeExplorers,
  useExplorerStore,
} from "./explorerStore";

const { loadTabs, saveTabs, freezeTabSelection } = vi.hoisted(() => ({
  loadTabs: vi.fn(),
  saveTabs: vi.fn(),
  freezeTabSelection: vi.fn(),
}));
vi.mock("../tabApi", () => ({ loadTabs, saveTabs, freezeTabSelection }));

it("waits for a fixed selection at exit and saves all referenced keys with tab metadata", async () => {
  const fixed: Selection = {
    kind: "frozen",
    key: "fixed",
    included: [],
    excluded: [],
  };
  const normalized: Selection = { ...fixed, key: "without-one" };
  loadTabs.mockResolvedValue({
    panes: [{ id: "primary", location: home }],
    activePaneId: "primary",
  });
  freezeTabSelection.mockResolvedValue(normalized);
  useSettings.setState({
    saved: {
      ...defaultSettings,
      general: { ...defaultSettings.general, explorerTabs: true },
    },
  });
  await initializeExplorers(false);
  const prefix = useExplorerStore.getState();
  const first = activeExplorerTab(prefix.panes[0]);
  let finish!: (selection: Selection) => void;
  const request: SearchRequest = {
    filter: { kind: "all", rules: [] },
    offset: 0,
    sort: "name",
    descending: false,
    seed: 0,
  };
  const pending = first.selection.getState().all(
    "scope",
    request,
    () =>
      new Promise<Selection>((resolve) => {
        finish = resolve;
      }),
  );
  prefix.duplicateTab("primary", first.tabId);
  const flush = flushExplorerTabs();
  let flushed = false;
  void flush.then(() => {
    flushed = true;
  });
  await Promise.resolve();
  expect(flushed).toBe(false);
  finish(fixed);
  await pending;
  expect(await flush).toBe(true);
  const tab = activeExplorerTab(useExplorerStore.getState().panes[0]);
  tab.selection
    .getState()
    .select("scope", request, "remove", 350, true, false, true);
  expect(await flushExplorerTabs()).toBe(true);

  const [scope, workspace, keys] = saveTabs.mock.lastCall!;
  expect(scope).toBe("explorer");
  const selections = (workspace: {
    panes: { tabs: { view: { selection: Selection } }[] }[];
  }) => workspace.panes[0].tabs.map((saved) => saved.view.selection);
  const amended = { ...fixed, excluded: ["remove"] };
  expect(selections(workspace)).toEqual([fixed, amended]);
  expect(workspace.panes[0].activeTabId).toBe(tab.tabId);
  expect(keys).toEqual(["fixed"]);
  expect(freezeTabSelection).not.toHaveBeenCalled();

  // Only a large set of overrides needs normalization. Further small edits
  // are based on the new key, so they do not rewrite the large selection.
  const large = {
    ...fixed,
    excluded: Array.from({ length: 512 }, (_, index) => "excluded-" + index),
  };
  tab.selection.setState({ stable: large, selection: large });
  expect(await flushExplorerTabs()).toBe(true);
  expect(freezeTabSelection).toHaveBeenCalledExactlyOnceWith(large);
  expect(selections(saveTabs.mock.lastCall![1])).toEqual([fixed, normalized]);
  expect(tab.selection.getState().selection).toEqual(normalized);

  tab.selection
    .getState()
    .select("scope", request, "new-exclusion", 2000, true, false, true);
  expect(await flushExplorerTabs()).toBe(true);
  expect(freezeTabSelection).toHaveBeenCalledTimes(1);
  expect(selections(saveTabs.mock.lastCall![1])).toEqual([
    fixed,
    { ...normalized, excluded: ["new-exclusion"] },
  ]);

  tab.selection
    .getState()
    .select("scope", request, "anchor", 250, false, false);
  let completeRange!: (selection: Selection) => void;
  const range = tab.selection.getState().range(
    "scope",
    request,
    "range-end",
    370,
    false,
    () =>
      new Promise<Selection>((resolve) => {
        completeRange = resolve;
      }),
  );
  const flushedRange = flushExplorerTabs();
  let rangeSaved = false;
  void flushedRange.then(() => {
    rangeSaved = true;
  });
  await Promise.resolve();
  expect(rangeSaved).toBe(false);
  const rangeSnapshot = { ...fixed, key: "range-snapshot" };
  completeRange(rangeSnapshot);
  await range;
  expect(await flushedRange).toBe(true);
  const view = saveTabs.mock.lastCall![1].panes[0].tabs.at(-1).view;
  expect(view.selection).toEqual(rangeSnapshot);
  expect(view.selectionAnchorId).toBe("anchor");

  // Starting disabled leaves Ctrl+A dynamic until tabs are enabled.
  useSettings.setState({ saved: defaultSettings });
  await tab.selection.getState().all("scope", request);
  expect(tab.selection.getState().selection.kind).toBe("query");
  const fromToggle: Selection = { ...fixed, key: "toggle-snapshot" };
  let resolveToggle!: (selection: Selection) => void;
  freezeTabSelection.mockReturnValueOnce(
    new Promise<Selection>((resolve) => {
      resolveToggle = resolve;
    }),
  );
  useSettings.setState({
    saved: {
      ...defaultSettings,
      general: { ...defaultSettings.general, explorerTabs: true },
    },
  });
  const scopePending = tab.selection.getState().pendingSnapshot;
  expect(scopePending).toBeDefined();
  resolveToggle(fromToggle);
  await scopePending;
  expect(await flushExplorerTabs()).toBe(true);
  expect(tab.selection.getState().selection).toEqual(fromToggle);
  expect(
    isSelected(tab.selection.getState().selection, "new-arrival", 9000),
  ).toBe(false);
  expect(
    saveTabs.mock.lastCall![1].panes[0].tabs.at(-1).view.selection,
  ).toEqual(fromToggle);

  await tab.selection.getState().all("scope", request);
  let resolveOld!: (selection: Selection) => void;
  freezeTabSelection.mockReturnValueOnce(
    new Promise<Selection>((resolve) => {
      resolveOld = resolve;
    }),
  );
  freezeCarriedExplorerSelections();
  const oldPending = tab.selection.getState().pendingSnapshot;
  tab.selection
    .getState()
    .select("scope", request, "new-choice", 3, false, false);
  resolveOld(fromToggle);
  await oldPending;
  expect(tab.selection.getState().selection).toEqual({
    kind: "ids",
    ids: ["new-choice"],
  });
});
