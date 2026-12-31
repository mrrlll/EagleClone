import type { ContextTarget } from "./ContextActions";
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
): ContextTarget | null {
  const point = menuPoint(event);
  if (pane.pendingSelection) return null;
  const keep = pane.selectedAt(asset.id, index);
  const count = keep ? pane.selectionSummary.data?.count : 1;
  if (!count || (keep && pane.selectionSummary.isFetching)) return null;
  if (!keep) pane.selectAsset(asset, index);
  return {
    kind: "file",
    asset,
    selection: keep ? pane.selection : { kind: "ids", ids: [asset.id] },
    count,
    ...point,
  };
}
