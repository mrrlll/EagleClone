import { useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/react";
import { invoke } from "../ipc";
import { tauriEvents } from "../events";
import { useTauriEvent } from "../useTauriEvent";
import type { DragSource, DropTarget, LocationDropTarget } from "../Dragging";
import type { Selection } from "../generated/Selection";
import type { OperationRequest } from "../generated/OperationRequest";
import { notifyError as setError } from "../app/useNotifications";
import { locationTitle } from "../app/useLibraryLocation";
import { useExplorerStore, type ExplorerPaneId } from "./explorerStore";
import type { ExplorerPaneModel } from "./useExplorerPane";

type DragManager = { actions: { stop(args?: { canceled?: boolean }): void } };

/**
 * Dragging in the library: files onto folders, collections and tags (or out
 * of the window to the OS), and a location onto a list or its edge to split.
 */
export function useLibraryDrag({
  explorers,
  selectedCount,
  dragActive,
  prepareDrop,
  setDropMessage,
  closePreviewForNavigation,
  focusPane,
}: {
  explorers: Record<ExplorerPaneId, ExplorerPaneModel>;
  /** The active list's selection size, for a query selection. */
  selectedCount: number;
  dragActive: RefObject<boolean>;
  prepareDrop: (request: OperationRequest) => Promise<unknown>;
  setDropMessage: (message: string) => void;
  closePreviewForNavigation: () => void;
  focusPane: (id: ExplorerPaneId) => void;
}) {
  const qc = useQueryClient();
  const dragSelection = useRef<Selection | null>(null);
  // Leaving the window during a tile drag hands the files to the OS, so they
  // can be dropped into Explorer or another app.
  const stopOutbound = useRef<(() => void) | null>(null);
  const outbound = useRef(false);
  const [dragName, setDragName] = useState("");
  const [draggingLocation, setDraggingLocation] = useState(false);
  useTauriEvent(tauriEvents.fileDragEnd, () => {
    outbound.current = false;
  });
  function start(event: DragStartEvent, manager: DragManager) {
    const data = event.operation.source?.data as DragSource | undefined;
    if (!data) return;
    dragActive.current = true;
    setDropMessage("");
    if (data.kind === "location") {
      setDraggingLocation(true);
      setDragName(locationTitle(data.location));
      return;
    }
    const pane = explorers[data.paneId];
    if (!pane.selectedAt(data.asset.id, data.index)) {
      pane.selectAsset(data.asset, data.index);
      dragSelection.current = { kind: "ids", ids: [data.asset.id] };
    } else dragSelection.current = pane.selection;
    const captured = dragSelection.current;
    const count = captured.kind === "ids" ? captured.ids.length : selectedCount;
    setDragName(
      count > 1 ? `${count.toLocaleString()} 件の画像` : data.asset.name,
    );
    if (event.nativeEvent instanceof KeyboardEvent) return;
    const leave = () => {
      stopOutbound.current?.();
      outbound.current = true;
      manager.actions.stop({ canceled: true });
      invoke("start_file_drag", {
        selection: captured,
        primary: data.asset.id,
      }).catch((error) => {
        outbound.current = false;
        setError(String(error));
      });
    };
    const move = (e: PointerEvent) => {
      if (
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth - 1 ||
        e.clientY >= window.innerHeight - 1
      )
        leave();
    };
    // Capture phase: dnd-kit stops pointermove from bubbling past the document.
    window.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    stopOutbound.current = () => {
      window.removeEventListener("pointermove", move, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      stopOutbound.current = null;
    };
  }
  async function end(event: DragEndEvent) {
    stopOutbound.current?.();
    dragActive.current = false;
    setDragName("");
    setDraggingLocation(false);
    const captured = dragSelection.current;
    dragSelection.current = null;
    const data = event.operation.source?.data as DragSource | undefined;
    if (event.canceled || !data) return;
    if (data.kind === "location") {
      const target = event.operation.target?.data.locationTarget as
        LocationDropTarget | undefined;
      if (!target) return;
      const state = useExplorerStore.getState();
      const { paneId, edge } = target;
      if (!state.panes.some((pane) => pane.id === paneId)) return;
      if (!state.split && edge !== "center") {
        const opened = state.splitAt(paneId, edge, data.location);
        if (opened) focusPane(opened);
      } else {
        closePreviewForNavigation();
        explorers[paneId].library.replace(data.location);
        state.activate(paneId);
        focusPane(paneId);
      }
      return;
    }
    const target = event.operation.target?.data.target as
      DropTarget | undefined;
    if (!target || !captured || target.paneId === data.paneId) return;
    try {
      if (target.kind === "folder") {
        await prepareDrop({
          kind: "move_selection",
          selection: captured,
          directory: target.value,
        });
        return;
      }
      if (target.kind === "collection")
        await invoke("assign_selection", {
          id: target.value,
          selection: captured,
          remove: false,
        });
      else
        await invoke("update_selection", {
          selection: captured,
          patch: {
            name: null,
            note: null,
            rating: null,
            tags: { kind: "add", values: [target.value] },
          },
        });
      await qc.invalidateQueries();
      setDropMessage(
        target.kind === "collection"
          ? "フォルダに追加しました"
          : `タグ「${target.value}」を追加しました`,
      );
    } catch (error) {
      setError(String(error));
    }
  }
  return { start, end, outbound, dragName, draggingLocation };
}
