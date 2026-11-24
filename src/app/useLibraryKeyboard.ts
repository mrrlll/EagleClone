import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { actions, matchesShortcut } from "../actions";
import { renameAsset, renameFolder } from "../rename/renameStore";
import { useSettings } from "../settings/settingsStore";
import { seekStep, useAudio } from "../audio/audioStore";
import type { Asset } from "../generated/Asset";
import type { Selection } from "../generated/Selection";
import type { InspectorField } from "../inspector/sectionOrder";
import type { ClipboardAction } from "../explorer/useFileClipboard";

const clipboardKeys: Record<string, ClipboardAction | undefined> = {
  c: "copy",
  x: "cut",
  v: "paste",
};

export function useLibraryKeyboard({
  go,
  goUp,
  readerOpen,
  splitView,
  viewerOpen,
  selected,
  showPreview,
  closeReader,
  dragActive,
  openPalette,
  focusSearch,
  toggleInspector,
  focusInspector,
  undo,
  rate,
  onSelectAll,
  getPickedFolder,
  createFolder,
  fileClipboard,
  createFolderNeedsListFocus,
  paneElement,
  canvasElement,
  random,
  reshuffle,
  selectedCount,
  hasSelection,
  pendingSelection,
  inTrash,
  selection,
  trashAction,
  pointerAims,
  hoveredTile,
  selectedAt,
  selectAsset,
  setSelected,
}: {
  go: (delta: number) => void;
  /** Alt+↑: the parent folder; undefined where there is none. */
  goUp: (() => void) | undefined;
  readerOpen: boolean;
  splitView: boolean;
  viewerOpen: boolean;
  selected: Asset | null;
  showPreview: (asset: Asset) => void;
  closeReader: () => void;
  dragActive: RefObject<boolean>;
  openPalette: () => void;
  focusSearch: () => void;
  toggleInspector: () => void;
  focusInspector: (field: InspectorField) => void;
  undo: () => void;
  rate: (rating: number) => void;
  onSelectAll: () => void;
  getPickedFolder: () => string | null;
  createFolder: () => void;
  fileClipboard: (action: ClipboardAction) => void;
  createFolderNeedsListFocus: boolean;
  paneElement: RefObject<HTMLElement | null>;
  canvasElement: () => HTMLDivElement | null;
  random: boolean;
  reshuffle: () => void;
  selectedCount: number;
  hasSelection: boolean;
  pendingSelection: boolean;
  inTrash: boolean;
  selection: Selection;
  trashAction: (action: "trash", selection: Selection) => Promise<void>;
  pointerAims: RefObject<boolean>;
  hoveredTile: () => { asset: Asset; index: number } | null;
  selectedAt: (id: string, index: number) => boolean;
  selectAsset: (asset: Asset, index: number) => void;
  setSelected: (asset: Asset) => void;
}) {
  // Alt+←→ and the mouse's back and forward buttons move through the places
  // visited, as in Explorer. The webview would otherwise take them for its
  // own page history.
  const historyGo = useRef(go);
  historyGo.current = go;
  const upRef = useRef(goUp);
  upRef.current = goUp;
  const closeViewer = useEffectEvent(closeReader);
  const explorerHasFocus = useEffectEvent((target: EventTarget | null) => {
    return (
      splitView &&
      target instanceof Element &&
      (paneElement.current?.contains(target) ||
        !!target.closest(
          ".app > main > .library-header, .filter-bar, .tag-manager",
        ))
    );
  });
  useEffect(() => {
    const blocked = (target: EventTarget | null) =>
      (readerOpen && !explorerHasFocus(target)) ||
      !!document.querySelector('[role="dialog"]');
    function keys(e: KeyboardEvent) {
      if (
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        (!matchesShortcut("back", e) &&
          !matchesShortcut("forward", e) &&
          !matchesShortcut("up", e))
      )
        return;
      e.preventDefault();
      const element = e.target as HTMLElement;
      if (
        e.isComposing ||
        blocked(element) ||
        element.closest("input,textarea,select,[contenteditable=true]")
      )
        return;
      if (e.key === "ArrowUp") upRef.current?.();
      else historyGo.current(e.key === "ArrowLeft" ? -1 : 1);
    }
    function buttons(e: MouseEvent) {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.type === "mouseup" && !blocked(document.activeElement))
        historyGo.current(e.button === 3 ? -1 : 1);
    }
    window.addEventListener("keydown", keys);
    window.addEventListener("mousedown", buttons);
    window.addEventListener("mouseup", buttons);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener("mousedown", buttons);
      window.removeEventListener("mouseup", buttons);
    };
  }, [readerOpen, splitView]);
  // A plugin's viewer closes with Escape like the app's own readers (while
  // the main window has the keys; inside the viewer they are the plugin's).

  useEffect(() => {
    if (!viewerOpen || splitView) return;
    function close(e: KeyboardEvent) {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector('[role="dialog"]')
      )
        closeViewer();
    }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [viewerOpen, splitView]);
  const keyboard = useEffectEvent((e: KeyboardEvent) => {
    const explorerFocused = explorerHasFocus(e.target);
    const inPlayer =
      e.target instanceof Element && !!e.target.closest(".audio-player");
    if (
      (readerOpen && !explorerFocused && !inPlayer) ||
      e.isComposing ||
      dragActive.current ||
      e.defaultPrevented ||
      document.querySelector('[role="dialog"]')
    )
      return;
    if (audioKeys(e)) return;
    if (inPlayer && readerOpen && !explorerFocused) return;
    if (matchesShortcut("palette", e)) {
      e.preventDefault();
      openPalette();
      return;
    }
    if (matchesShortcut("inspector", e)) {
      e.preventDefault();
      toggleInspector();
      return;
    }
    const element = e.target as HTMLElement;
    const editing = element.closest(
      "input,textarea,select,[contenteditable=true]",
    );
    if (matchesShortcut("search", e) && (!editing || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      focusSearch();
      return;
    }
    if (editing) return;
    if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && paneElement.current?.contains(element)) {
      const action = clipboardKeys[e.key.toLowerCase()];
      if (action) {
        e.preventDefault();
        if (!e.repeat) fileClipboard(action);
        return;
      }
    }
    if (matchesShortcut("newFolder", e)) {
      if (
        !createFolderNeedsListFocus ||
        paneElement.current?.contains(element)
      ) {
        e.preventDefault();
        createFolder();
      }
      return;
    }
    if (selectedCount > 0 && canvasElement()?.contains(element)) {
      const field = matchesShortcut("inspectorTags", e)
        ? "tags"
        : selectedCount !== 1
          ? null
          : matchesShortcut("inspectorNote", e)
            ? "note"
            : matchesShortcut("inspectorName", e)
              ? "name"
              : null;
      if (field) {
        e.preventDefault();
        focusInspector(field);
        return;
      }
    }
    if (matchesShortcut("selectAll", e)) {
      e.preventDefault();
      onSelectAll();
      return;
    }
    if (matchesShortcut("undo", e)) {
      e.preventDefault();
      undo();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (
      hasSelection &&
      !pendingSelection &&
      !inTrash &&
      matchesShortcut("rate", e)
    ) {
      e.preventDefault();
      rate(Number(e.key));
      return;
    }
    if (element.closest("button:not(.tile)")) return;
    if (random && matchesShortcut("shuffle", e)) {
      e.preventDefault();
      reshuffle();
      return;
    }
    // F2: rename, as in Explorer (the picked subfolder card, else the file).
    if (matchesShortcut("rename", e)) {
      const folder = getPickedFolder();
      if (folder) renameFolder(folder);
      else if (selected && selectedCount <= 1) renameAsset(selected);
      else return;
      e.preventDefault();
      return;
    }
    if (
      matchesShortcut("trash", e) &&
      hasSelection &&
      !pendingSelection &&
      !inTrash
    ) {
      e.preventDefault();
      void trashAction("trash", selection);
      return;
    }
    // 環境設定 → Space キー: リストをスクロール leaves Space to the list.
    if (
      matchesShortcut("preview", e) &&
      useSettings.getState().saved.controls.space === "scroll"
    )
      return;
    // Space opens the file under the mouse (Eagle-like); Enter, or Space
    // after moving by keyboard, opens the selected one.
    const hovered =
      matchesShortcut("preview", e) && pointerAims.current
        ? hoveredTile()
        : null;
    if (hovered) {
      e.preventDefault();
      // Within a multi-selection it only becomes the shown file.
      if (!selectedAt(hovered.asset.id, hovered.index))
        selectAsset(hovered.asset, hovered.index);
      else setSelected(hovered.asset);
      showPreview(hovered.asset);
    } else if (
      selected &&
      (matchesShortcut("preview", e) || matchesShortcut("open", e))
    ) {
      e.preventDefault();
      showPreview(selected);
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });
}

/**
 * The audio player's keys (only while it is open). Text fields keep their
 * letters; the player's own sliders do not need them.
 */
function audioKeys(e: KeyboardEvent) {
  const { controls, keyed, current } = useAudio.getState();
  if (!controls) return false;
  const element = e.target as HTMLElement;
  if (
    element.closest(
      "textarea,select,[contenteditable=true],input:not([type=range])",
    )
  )
    return false;
  if (e.key === "Escape") {
    // A sound started with Space stops with Escape, as a quick listen does.
    if (keyed && current?.playing) controls.pause();
    return false;
  }
  const run: [keyof typeof actions, () => void][] = [
    ["audioToggle", controls.toggle],
    ["audioBack", () => controls.seekBy(-seekStep)],
    ["audioForward", () => controls.seekBy(seekStep)],
    ["audioMute", controls.toggleMute],
    ["audioPrevious", controls.previous],
    ["audioNext", controls.next],
  ];
  const hit = run.find(([action]) => matchesShortcut(action, e));
  if (!hit) return false;
  e.preventDefault();
  hit[1]();
  return true;
}
