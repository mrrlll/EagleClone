import { expect, it, vi } from "vitest";
import { home, locationKey } from "../app/useLibraryLocation";
import { freezeTabSelection, type FrozenSelection } from "../tabApi";
import type { Selection } from "../generated/Selection";
import {
  activeExplorerTab,
  freezeCarriedExplorerSelections,
  inactivePanes,
  resolveExplorerVisitSelection,
  restoreExplorerPanes,
  useExplorerStore,
} from "./explorerStore";
import {
  canApplyExplorerVisit,
  type ExplorerVisit,
} from "./useLocationHistory";

vi.mock("../tabApi", () => ({ freezeTabSelection: vi.fn() }));

function previousVisit(folder: string): ExplorerVisit {
  const selection: Selection = {
    kind: "query",
    request: {
      filter: { kind: "directory", path: folder },
      offset: 0,
      sort: "name",
      descending: false,
      seed: 0,
    },
    ranges: null,
    excluded: [],
    included: [],
  };
  return {
    scope: folder,
    scrollTop: 0,
    loadedCount: 1,
    selectedId: null,
    folderExpanded: undefined,
    selection: {
      selection,
      anchor: null,
      anchorId: null,
      excludedPositions: {},
    },
    folderPick: { path: null, collectionId: null },
  };
}

it("snapshots back, forward, hidden and pending restores at the enabling event", async () => {
  const panes = restoreExplorerPanes(
    { panes: [{ id: "primary", location: home }] },
    inactivePanes.primary.display,
    false,
  );
  useExplorerStore.setState({ panes, split: null, activePaneId: "primary" });
  const store = useExplorerStore.getState();
  const primary = activeExplorerTab(panes[0]);
  const hiddenId = store.openTab("primary")!;
  store.activateTab("primary", primary.tabId);
  store.splitAt("primary", "right", home);
  const [left, right] = useExplorerStore.getState().panes;
  const hidden = left.tabs.find((tab) => tab.tabId === hiddenId)!;
  const secondary = activeExplorerTab(right);
  const visits = ["back", "forward", "hidden", "pending", "startup"].map(
    previousVisit,
  );
  for (const [index, tab] of [primary, primary, hidden, secondary].entries()) {
    const visit = visits[index];
    const location = { ...home, source: visit.scope };
    tab.history.setState((state) => ({
      entries: [
        ...state.entries,
        { location, key: locationKey(location), view: visit },
      ],
    }));
  }
  secondary.history.setState({ restore: visits[3] });
  hidden.runtime.restore = {
    ...visits[4],
    selection: visits[4].selection.selection,
    selectionAnchorId: null,
  };

  let inventory = ["original"];
  const fixed = new Map<string, string[]>();
  const complete: (() => void)[] = [];
  vi.mocked(freezeTabSelection).mockImplementation((selection) => {
    if (
      selection.kind !== "query" ||
      selection.request.filter.kind !== "directory"
    )
      throw Error("expected folder query");
    const key = selection.request.filter.path;
    fixed.set(key, [...inventory]);
    return new Promise<FrozenSelection>((resolve, reject) =>
      complete.push(() =>
        key === "forward"
          ? reject(Error("freeze failed"))
          : resolve({ kind: "frozen", key, included: [], excluded: [] }),
      ),
    );
  });

  freezeCarriedExplorerSelections();
  expect(freezeTabSelection).toHaveBeenCalledTimes(visits.length);
  inventory = [...inventory, "new-arrival"];
  // Navigate backwards before the first result and settle IPCs out of order.
  primary.history.setState({ restore: visits[0] });
  const restoring = resolveExplorerVisitSelection(
    primary.history.getState().restore!.selection.selection,
  );
  expect(restoring).toBeDefined();
  const attempt = {
    view: visits[0],
    sequence: primary.selection.getState().sequence,
  };
  const request = visits[0].selection.selection;
  if (request.kind !== "query") throw Error("expected query");
  primary.selection
    .getState()
    .select(visits[0].scope, request.request, "user-picked", 0, false, false);
  expect(
    canApplyExplorerVisit(
      attempt,
      primary.history.getState().restore,
      primary.selection.getState().sequence,
    ),
  ).toBe(false);
  primary.history.setState({ restore: visits[1] });
  expect(
    canApplyExplorerVisit(
      attempt,
      primary.history.getState().restore,
      attempt.sequence,
    ),
  ).toBe(false);

  complete.reverse().forEach((finish) => finish());
  for (const visit of visits) {
    const result = await resolveExplorerVisitSelection(
      visit.selection.selection,
    );
    expect(fixed.get(visit.scope)).toEqual(["original"]);
    expect(result?.kind).toBe(visit.scope === "forward" ? "ids" : "frozen");
    if (result?.kind === "ids") expect(result.ids).toEqual([]);
  }
  expect(
    resolveExplorerVisitSelection(visits[1].selection.selection),
  ).toBeDefined();
  expect(freezeTabSelection).toHaveBeenCalledTimes(visits.length);
});
