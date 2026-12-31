import { beforeEach, describe, expect, it, vi } from "vitest";
import { home } from "../app/useLibraryLocation";
import type { SearchRequest } from "../generated/SearchRequest";
import type { TabFileLocation } from "../generated/TabFileLocation";
import {
  activeExplorerTab,
  inactivePanes,
  restoreExplorerPanes,
  useExplorerStore,
} from "./explorerStore";
import {
  beginExplorerFileReveal,
  revealViewportMatches,
} from "./revealExplorerFile";

const target: TabFileLocation = { id: "revealed", folder: "C:/originals" };
function setup() {
  const tab = activeExplorerTab(useExplorerStore.getState().panes[0]);
  let complete!: (target: TabFileLocation | null) => void;
  const open = vi.fn();
  const lookup = () =>
    new Promise<TabFileLocation | null>((resolve) => {
      complete = resolve;
    });
  const result = beginExplorerFileReveal("primary", tab.tabId)(
    target.id!,
    open,
    lookup,
  );
  return { tab, complete, open, result };
}

beforeEach(() => {
  const panes = restoreExplorerPanes(
    { panes: [{ id: "primary", location: home }] },
    inactivePanes.primary.display,
    false,
  );
  useExplorerStore.setState({ panes, split: null, activePaneId: "primary" });
});

describe("file reveal", () => {
  it("distinguishes an unavailable file from a cancelled request", async () => {
    const { complete, open, result } = setup();
    complete(null);
    expect(await result).toBe("unavailable");
    expect(open).not.toHaveBeenCalled();
  });

  it("preserves a newer selection in the same explorer", async () => {
    const { tab, complete, open, result } = setup();
    const request: SearchRequest = {
      filter: { kind: "all", rules: [] },
      offset: 0,
      sort: "name",
      descending: false,
      seed: 0,
    };
    tab.selection
      .getState()
      .select("scope", request, "newer", 212, false, false);
    complete(target);
    expect(await result).toBe("cancelled");
    expect(open).not.toHaveBeenCalled();
  });

  it("cancels when the user activates another pane even if they return", async () => {
    const { tab, complete, open, result } = setup();
    const store = useExplorerStore.getState();
    store.splitAt("primary", "right", home);
    store.activateTab("primary", tab.tabId);
    complete(target);
    expect(await result).toBe("cancelled");
    expect(open).not.toHaveBeenCalled();
  });

  it("commits the result of only the most recent call", async () => {
    const stale = setup();
    const current = setup();
    current.complete(target);
    expect(await current.result).toBe("opened");
    stale.complete(null);
    expect(await stale.result).toBe("cancelled");
    expect(current.open).toHaveBeenCalledExactlyOnceWith(target);
    expect(stale.open).not.toHaveBeenCalled();
  });
  it("rejects a stale request before lookup after reader identity resolves", async () => {
    const tab = activeExplorerTab(useExplorerStore.getState().panes[0]);
    const locate = beginExplorerFileReveal("primary", tab.tabId);
    const store = useExplorerStore.getState();
    const other = store.openTab("primary")!;
    store.activateTab("primary", tab.tabId);
    expect(other).not.toBe(tab.tabId);
    const open = vi.fn();
    const lookup = vi.fn(async () => target);
    expect(await locate(target.id!, open, lookup)).toBe("cancelled");
    expect(open).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });
});

it("invalidates a page-300 reveal after new input or selection, even for the same ID", () => {
  const job = { id: "asset-300", interaction: 10, sequence: 4 };
  expect(revealViewportMatches(job, job)).toBe(true);
  expect(revealViewportMatches(job, { ...job, interaction: 11 })).toBe(false);
  expect(revealViewportMatches(job, { ...job, sequence: 5 })).toBe(false);
  expect(revealViewportMatches(job, { ...job, id: undefined })).toBe(false);
});
