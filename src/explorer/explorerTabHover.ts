import { useEffect, useRef } from "react";
import { useExplorerStore, type ExplorerPaneId } from "./explorerStore";

export interface ExplorerTabTarget {
  paneId: ExplorerPaneId;
  tabId?: string;
}

export function explorerTabTarget(
  hit: Element | null,
): ExplorerTabTarget | undefined {
  const strip = hit?.closest<HTMLElement>("[data-explorer-tab-strip]");
  const paneId = strip?.dataset.explorerTabStrip;
  if (paneId !== "primary" && paneId !== "secondary") return;
  return {
    paneId,
    tabId: hit?.closest<HTMLElement>("[data-explorer-tab-id]")?.dataset
      .explorerTabId,
  };
}

export function isExplorerDropHeading(
  hit: Element | null,
  tabsEnabled: boolean,
) {
  return !!hit?.closest(
    tabsEnabled
      ? "[data-explorer-tab-strip], .explorer-pane-header, .asset-list-header"
      : "[data-explorer-tab-strip], .explorer-pane-header",
  );
}

export function createTabHover(
  activate: (target: Required<ExplorerTabTarget>) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hovered: ExplorerTabTarget | undefined;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    hovered = undefined;
  };
  return {
    clear,
    enter(target: ExplorerTabTarget | undefined) {
      if (
        hovered?.paneId === target?.paneId &&
        hovered?.tabId === target?.tabId
      )
        return;
      clear();
      if (!target?.tabId) return;
      const { paneId, tabId } = target;
      hovered = target;
      timer = setTimeout(() => activate({ paneId, tabId }), 500);
    },
  };
}

export function useExplorerTabHover() {
  const hover = useRef(
    createTabHover(({ paneId, tabId }) => {
      useExplorerStore.getState().activateTab(paneId, tabId);
    }),
  ).current;
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") hover.clear();
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      hover.clear();
    };
  }, [hover]);
  return hover;
}
