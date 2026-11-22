import { useEffect, useEffectEvent } from "react";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import { notifyError } from "../app/useNotifications";
import { useExplorerStore, type ExplorerPaneId } from "./explorerStore";

type Drop = { directory: string } | { collectionId?: string };

function destination({ x, y }: { x: number; y: number }) {
  // Tauri reports physical client pixels. Hit testing uses CSS pixels.
  const hit = document.elementFromPoint(
    x / window.devicePixelRatio,
    y / window.devicePixelRatio,
  );
  const pane = hit?.closest<HTMLElement>("[data-explorer-pane]");
  const view = pane?.querySelector<HTMLElement>(
    ":scope > .folder-view:not([hidden])",
  );
  const paneId = pane?.dataset.explorerPane as ExplorerPaneId | undefined;
  const { panes, activePaneId } = useExplorerStore.getState();
  const location = panes.find((pane) => pane.id === (paneId ?? activePaneId))
    ?.location;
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
) {
  const handle = useEffectEvent(
    (event: DragDropEvent, highlight: (target?: HTMLElement) => void) => {
      if (event.type === "leave" || blocked()) {
        highlight();
        return;
      }
      const target = destination(event.position);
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
