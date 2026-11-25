import type { ContextTarget } from "../ContextActions";
import type { Asset } from "../generated/Asset";
import type { ExplorerPaneModel } from "../explorer/useExplorerPane";

/** Where a context menu opens: the pointer, or near the element for a key. */
export function menuPoint(event: React.MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: event.clientX || rect.left + 20,
    y: event.clientY || rect.top + 20,
  };
}

/**
 * The menu for a file: the whole selection when the file is in it, otherwise
 * the file alone (which becomes the selection). Nothing while a selection is
 * still being made.
 */
export function fileTarget(
  event: React.MouseEvent,
  asset: Asset,
  index: number,
  pane: ExplorerPaneModel,
  /** The size of a query selection. */
  selectedCount: number,
): ContextTarget | null {
  if (pane.pendingSelection) return null;
  const point = menuPoint(event);
  const keep = pane.selectedAt(asset.id, index);
  if (!keep) pane.selectAsset(asset, index);
  return {
    kind: "file",
    asset,
    selection: keep ? pane.selection : { kind: "ids", ids: [asset.id] },
    count: keep
      ? pane.selection.kind === "ids"
        ? pane.selection.ids.length
        : selectedCount
      : 1,
    ...point,
  };
}
