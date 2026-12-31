import { useEffect, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/react";
import { invoke } from "../ipc";
import { tauriEvents } from "../events";
import { useTauriEvent } from "../useTauriEvent";
import type { DragSource, DropTarget, LocationDropTarget } from "./Dragging";
import type { SearchRequest } from "../generated/SearchRequest";
import type { Selection } from "../generated/Selection";
import type { OperationRequest } from "../generated/OperationRequest";
import { notifyError as setError } from "../app/useNotifications";
import { captureDragSelection } from "./dragSelection";
import {
  explorerTabTarget,
  isExplorerDropHeading,
  useExplorerTabHover,
  type ExplorerTabTarget,
} from "./explorerTabHover";
import { locationTitle } from "../app/useLibraryLocation";
import { useExplorerStore, type ExplorerPaneId } from "./explorerStore";
import { useSettings } from "../settings/settingsStore";
import type { ExplorerPaneModel } from "./useExplorerPane";

type DragManager = { actions: { stop(args?: { canceled?: boolean }): void } };

/**
 * Dragging in the library: files onto folders, collections and tags (or out
 * of the window to the OS), and a location onto a list or its edge to split.
 */
export function useLibraryDrag({
  explorers,
  dragActive,
  prepareDrop,
  setDropMessage,
  closePreviewForNavigation,
  focusPane,
  onReaderTabDrop,
}: {
  explorers: Record<ExplorerPaneId, ExplorerPaneModel>;
  dragActive: RefObject<boolean>;
  prepareDrop: (request: OperationRequest) => Promise<unknown>;
  setDropMessage: (message: string) => void;
  closePreviewForNavigation: () => void;
  focusPane: (id: ExplorerPaneId) => void;
  onReaderTabDrop?: (
    selection: Selection,
    origin: { paneId: ExplorerPaneId; request: SearchRequest },
  ) => void | Promise<unknown>;
}) {
  const qc = useQueryClient();
  const source = useRef<DragSource | null>(null);
  const origin = useRef<{
    paneId: ExplorerPaneId;
    tabId: string;
    request: SearchRequest;
  } | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const dragSelection = useRef<ReturnType<typeof captureDragSelection> | null>(
    null,
  );
  const hover = useExplorerTabHover();
  // Leaving the window during a tile drag hands the files to the OS, so they
  // can be dropped into Explorer or another app.
  const stopOutbound = useRef<(() => void) | null>(null);
  const outbound = useRef(false);
  const cancelPendingOutbound = useRef<(() => void) | null>(null);
  const [dragName, setDragName] = useState("");
  const [draggingLocation, setDraggingLocation] = useState(false);
  useTauriEvent(tauriEvents.fileDragEnd, () => {
    outbound.current = false;
  });
  function takeSelection() {
    const captured = dragSelection.current;
    dragSelection.current = null;
    return captured;
  }
  const reportError = (error: unknown) => setError(String(error));
  useEffect(
    () => () => {
      stopOutbound.current?.();
      cancelPendingOutbound.current?.();
      void takeSelection()?.().catch(reportError);
    },
    [],
  );
  function start(event: DragStartEvent, manager: DragManager) {
    const data = event.operation.source?.data as DragSource | undefined;
    if (!data) return;
    cancelPendingOutbound.current?.();
    stopOutbound.current?.();
    void takeSelection()?.().catch(reportError);
    dragActive.current = true;
    if (
      data.kind !== "location" &&
      data.kind !== "asset" &&
      data.kind !== "explorer-tab"
    )
      return;
    source.current = data;
    setDropMessage("");
    const native = event.nativeEvent ?? event.operation.activatorEvent;
    const keyboard = native instanceof KeyboardEvent;
    pointer.current =
      !keyboard && native instanceof MouseEvent
        ? { x: native.clientX, y: native.clientY }
        : null;
    if (data.kind === "location") {
      setDraggingLocation(true);
      setDragName(locationTitle(data.location));
    }
    if (data.kind === "asset") {
      const pane = explorers[data.paneId];
      origin.current = {
        paneId: data.paneId,
        tabId: pane.tabId,
        request: pane.request,
      };
      const selected = pane.selectedAt(data.asset.id, data.index);
      const captured: Selection = selected
        ? pane.selection
        : { kind: "ids", ids: [data.asset.id] };
      if (!selected) pane.selectAsset(data.asset, data.index);
      dragSelection.current = captureDragSelection(
        captured,
        pane.request.filter,
        pane.tabsEnabled,
        reportError,
      );
      const summary = pane.selectionSummary;
      const count = selected
        ? summary.isFetching
          ? undefined
          : summary.data?.count
        : 1;
      setDragName(
        count === undefined
          ? "選択したファイル"
          : count !== 1
            ? count.toLocaleString() + " 件の画像"
            : data.asset.name,
      );
    }
    if (keyboard) return;
    const leave = () => {
      hover.clear();
      if (data.kind !== "asset") return;
      const captured = takeSelection();
      if (!captured) return;
      stopOutbound.current?.();
      outbound.current = true;
      let cancelled = false;
      const clear = () => {
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("pointerup", cancel, true);
        if (cancelPendingOutbound.current === cancel)
          cancelPendingOutbound.current = null;
      };
      const cancel = () => {
        cancelled = true;
        outbound.current = false;
        clear();
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") cancel();
      };
      cancelPendingOutbound.current = cancel;
      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("pointerup", cancel, true);
      // Transfer ownership before stopping dnd-kit. Its cancelled end event
      // must leave the snapshot alive for the native drag.
      manager.actions.stop({ canceled: true });
      void captured(async (selection) => {
        clear();
        if (!cancelled)
          await invoke("start_file_drag", {
            selection,
            primary: data.asset.id,
          });
      }).catch((error) => {
        cancel();
        reportError(error);
      });
    };
    const move = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      if (
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth - 1 ||
        e.clientY >= window.innerHeight - 1
      ) {
        leave();
      } else if (data.kind === "asset") {
        hover.enter(
          explorerTabTarget(document.elementFromPoint(e.clientX, e.clientY)),
        );
      }
    };
    const release = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", release, true);
    document.documentElement.addEventListener("pointerleave", leave);
    stopOutbound.current = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      stopOutbound.current = null;
    };
  }
  async function end(event: DragEndEvent) {
    stopOutbound.current?.();
    hover.clear();
    dragActive.current = false;
    setDragName("");
    setDraggingLocation(false);
    const captured = takeSelection();
    const data = source.current;
    source.current = null;
    const dragOrigin = origin.current;
    origin.current = null;
    const at = pointer.current;
    pointer.current = null;
    if (event.canceled || !data) {
      await captured?.().catch(reportError);
      return;
    }
    const hit = at ? document.elementFromPoint(at.x, at.y) : null;
    const tabTarget = at
      ? explorerTabTarget(hit)
      : (event.operation.target?.data.explorerTab as
          ExplorerTabTarget | undefined);
    const state = useExplorerStore.getState();
    if (data.kind === "explorer-tab") {
      if (tabTarget?.paneId !== data.paneId || tabTarget.tabId === data.tabId)
        return;
      const slot = state.panes.find((entry) => entry.id === data.paneId);
      const element = hit?.closest<HTMLElement>("[data-explorer-tab-id]");
      const rect = element?.getBoundingClientRect();
      const index =
        slot?.tabs.findIndex((entry) => entry.tabId === tabTarget.tabId) ?? -1;
      const from =
        slot?.tabs.findIndex((entry) => entry.tabId === data.tabId) ?? -1;
      const after =
        rect && at ? at.x > rect.left + rect.width / 2 : index > from;
      const before =
        after && index >= 0 ? slot?.tabs[index + 1]?.tabId : tabTarget.tabId;
      state.moveTab(data.paneId, data.tabId, before);
      return;
    }
    if (data.kind === "location") {
      if (tabTarget) {
        closePreviewForNavigation();
        state.openTab(tabTarget.paneId, data.location);
        focusPane(tabTarget.paneId);
        return;
      }
      const target = event.operation.target?.data.locationTarget as
        LocationDropTarget | undefined;
      if (!target) return;
      const { paneId, edge } = target;
      if (!state.panes.some((pane) => pane.id === paneId)) return;
      if (!state.split && edge !== "center") {
        const opened = state.splitAt(paneId, edge, data.location);
        if (opened) focusPane(opened);
      } else {
        closePreviewForNavigation();
        explorers[paneId].library.history.leave();
        explorers[paneId].library.replace(data.location);
        state.activate(paneId);
        focusPane(paneId);
      }
      return;
    }
    if (!captured) return;
    if (
      tabTarget ||
      isExplorerDropHeading(
        hit,
        useSettings.getState().saved.general.explorerTabs,
      )
    ) {
      await captured().catch(reportError);
      return;
    }
    if (hit?.closest("[data-reader-tab-drop]")) {
      await captured(
        onReaderTabDrop && dragOrigin
          ? (selection) => onReaderTabDrop(selection, dragOrigin)
          : undefined,
      ).catch(reportError);
      return;
    }
    const target = event.operation.target?.data.target as
      DropTarget | undefined;
    if (
      !target ||
      (target.paneId === data.paneId && target.tabId === dragOrigin?.tabId)
    ) {
      await captured().catch(reportError);
      return;
    }
    await captured(async (selection) => {
      if (target.kind === "folder") {
        // Planning materializes IDs and paths in the journal. The dialog later
        // executes that plan by ID, without using the temporary selection.
        await prepareDrop({
          kind: "move_selection",
          selection,
          directory: target.value,
        });
        return;
      }
      if (target.kind === "collection")
        await invoke("assign_selection", {
          id: target.value,
          selection,
          remove: false,
        });
      else
        await invoke("update_selection", {
          selection,
          patch: {
            name: null,
            note: null,
            rating: null,
            tags: { kind: "add", values: [target.value] },
          },
        });
    })
      .then(() => {
        if (target.kind === "folder") return;
        void qc.invalidateQueries();
        setDropMessage(
          target.kind === "collection"
            ? "フォルダに追加しました"
            : `タグ「${target.value}」を追加しました`,
        );
      })
      .catch(reportError);
  }
  return { start, end, outbound, dragName, draggingLocation };
}
