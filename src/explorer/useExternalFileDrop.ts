import { useEffect, useEffectEvent } from "react";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import { notifyError } from "../app/useNotifications";
import { useSettings } from "../settings/settingsStore";
import { explorerTabTarget, isExplorerDropHeading, useExplorerTabHover } from "./explorerTabHover";
import { activeExplorerTab, useExplorerStore, type ExplorerPaneId } from "./explorerStore";

type Drop = { directory: string } | { collectionId?: string };

function destination(hit: Element | null) {
  const pane = hit?.closest<HTMLElement>("[data-explorer-pane]");
  const view = pane?.querySelector<HTMLElement>(
    ":scope > .folder-view:not([hidden])",
  );
  const paneId = pane?.dataset.explorerPane as ExplorerPaneId | undefined;
  const { panes, activePaneId } = useExplorerStore.getState();
  const slot = panes.find((pane) => pane.id === (paneId ?? activePaneId));
  const location = slot ? activeExplorerTab(slot).location : undefined;
  if (view && paneId && location?.source) {
    const card = hit?.closest<HTMLElement>(".subfolder-card[data-disk-folder]");
    return {
      highlight: card ?? view,
      drop: { directory: card?.dataset.diskFolder ?? location.source },
    };
  }
  const collection = location?.collection;
  return {
    highlight: undefined,
    drop: { collectionId: collection?.filter ? undefined : collection?.id },
  };
}

export function useExternalFileDrop(
  blocked: () => boolean,
  onDrop: (paths: string[], drop: Drop) => Promise<void>,
  onReaderTabDrop?: (paths: string[]) => void | Promise<unknown>,
) {
  const hover = useExplorerTabHover();
  const handle = useEffectEvent(
    (event: DragDropEvent, highlight: (target?: HTMLElement) => void) => {
      if (event.type === "leave" || blocked()) {
        highlight();
        hover.clear();
        return;
      }
      // Tauri reports physical client pixels. Hit testing uses CSS pixels.
      const hit = document.elementFromPoint(
        event.position.x / window.devicePixelRatio,
        event.position.y / window.devicePixelRatio,
      );
      const tab = explorerTabTarget(hit);
      if (event.type === "drop") hover.clear();
      else hover.enter(tab);
      if (hit?.closest("[data-reader-tab-drop]")) {
        highlight();
        if (event.type === "drop" && event.paths.length && onReaderTabDrop)
          void Promise.resolve().then(() => onReaderTabDrop(event.paths))
            .catch((error) => notifyError(String(error)));
        return;
      }
      const tabsEnabled = useSettings.getState().saved.general.explorerTabs;
      if (isExplorerDropHeading(hit, tabsEnabled) ||
          (tabsEnabled && !hit?.closest(".folder-view"))) {
        highlight();
        return;
      }
      const target = destination(hit);
      if (event.type === "drop") {
        highlight();
        if (event.paths.length)
          void onDrop(event.paths, target.drop).catch((error) =>
            notifyError(String(error)),
          );
      } else highlight(target.highlight);
    },
  );
  useEffect(() => {
    let current: HTMLElement | undefined;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const highlight = (target?: HTMLElement) => {
      if (target === current) return;
      current?.removeAttribute("data-external-drop-target");
      target?.setAttribute("data-external-drop-target", "true");
      current = target;
    };
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (!disposed) handle(payload, highlight);
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else cleanup = unlisten;
      })
      .catch((error) => notifyError(String(error)));
    return () => {
      disposed = true;
      cleanup?.();
      highlight();
    };
  }, []);
}
