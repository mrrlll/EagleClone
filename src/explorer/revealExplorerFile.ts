import { tabFileLocation } from "../tabApi";
import {
  getExplorerInteraction,
  useExplorerStore,
  type ExplorerPaneId,
} from "./explorerStore";

export type FileRevealResult = "opened" | "unavailable" | "cancelled";

let latestRequest = 0;

type LocationLookup = typeof tabFileLocation;
type OpenLocation = (
  target: NonNullable<Awaited<ReturnType<LocationLookup>>>,
) => void;

export function beginExplorerFileReveal(paneId: ExplorerPaneId, tabId: string) {
  const getActiveTab = () => {
    const state = useExplorerStore.getState();
    if (state.activePaneId !== paneId) return;
    const pane = state.panes.find(
      (entry) => entry.id === paneId && entry.activeTabId === tabId,
    );
    return pane?.tabs.find((tab) => tab.tabId === tabId);
  };
  const tab = getActiveTab();
  const generation = ++latestRequest;
  const interaction = getExplorerInteraction();
  const revision = tab?.history.getState().revision;
  const sequence = tab?.selection.getState().sequence;
  const isCurrent = () => {
    const active = getActiveTab();
    return (
      !!tab &&
      !!active &&
      generation === latestRequest &&
      interaction === getExplorerInteraction() &&
      active?.location === tab.location &&
      active.text === tab.text &&
      active.search === tab.search &&
      active.filterRows === tab.filterRows &&
      active.selected === tab.selected &&
      active.history.getState().revision === revision &&
      active.selection.getState().sequence === sequence
    );
  };
  return async (
    id: string,
    open: OpenLocation,
    locate: LocationLookup = tabFileLocation,
  ): Promise<FileRevealResult> => {
    if (!isCurrent()) return "cancelled";
    let target: Awaited<ReturnType<LocationLookup>>;
    try {
      target = await locate(id);
    } catch (error) {
      if (!isCurrent()) return "cancelled";
      throw error;
    }
    if (!isCurrent()) return "cancelled";
    if (!target) return "unavailable";
    open(target);
    return "opened";
  };
}
export function revealViewportMatches(
  expected: { id: string; interaction?: number; sequence?: number },
  current: { id?: string; interaction: number; sequence: number },
) {
  return (
    expected.id === current.id &&
    expected.interaction === current.interaction &&
    expected.sequence === current.sequence
  );
}
