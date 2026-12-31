import { describe, expect, it, vi } from "vitest";
import type { MouseEvent } from "react";
import type { Asset } from "../generated/Asset";
import type { ExplorerPaneModel } from "../explorer/useExplorerPane";
import { fileTarget } from "./contextTargets";

const asset = { id: "visible" } as Asset;
const event = {
  clientX: 20,
  clientY: 30,
  currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
} as unknown as MouseEvent;

function pane(count: number | undefined, isFetching = false, selected = true) {
  return {
    pendingSelection: false,
    selectedAt: () => selected,
    selectAsset: vi.fn(),
    selection: { kind: "ids", ids: ["outside", "visible"] },
    selectionSummary: { data: count === undefined ? undefined : { count }, isFetching },
  } as unknown as ExplorerPaneModel;
}

describe("file menu selection", () => {
  it("uses the scoped count even when the old selection still contains an out-of-scope ID", () => {
    expect(fileTarget(event, asset, 0, pane(1))).toMatchObject({ kind: "file", count: 1 });
  });

  it("does not offer bulk or single actions while a selected target's count is unresolved", () => {
    expect(fileTarget(event, asset, 0, pane(undefined))).toBeNull();
    expect(fileTarget(event, asset, 0, pane(2, true))).toBeNull();
    expect(fileTarget(event, asset, 0, pane(0))).toBeNull();
  });

  it("selects an unselected file individually while the old selection is being counted", () => {
    const target = pane(undefined, true, false);
    expect(fileTarget(event, asset, 7, target)).toMatchObject({
      count: 1, selection: { kind: "ids", ids: ["visible"] },
    });
    expect(target.selectAsset).toHaveBeenCalledWith(asset, 7);
  });
});
