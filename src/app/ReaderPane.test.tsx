import { Children, isValidElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { Asset } from "../generated/Asset";
import { prepareReaderClose } from "../viewer/ReaderHandle";
import { ReaderPane } from "./ReaderPane";

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useEffect: vi.fn(),
  useRef: (value: unknown) => ({ current: value }),
}));

function findSheetClose(node: ReactNode, asset: Asset): (() => Promise<void>) | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; asset?: Asset; onClose?: () => Promise<void> }>(child)) continue;
    if (child.props.asset === asset) return child.props.onClose;
    const found = findSheetClose(child.props.children, asset);
    if (found) return found;
  }
}

it("delegates legacy sheet Escape so only the parent confirms discarding the trial", async () => {
  const asset = { id: "trial", kind: "sheet", name: "Trial.xlsx" } as Asset;
  const reader = { flush: vi.fn(() => true), hasUnsavedTrial: () => true };
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const close = vi.fn();
  const closeFromApp = async () => {
    if (await prepareReaderClose([reader], confirm)) close();
  };
  const pane = ReaderPane({
    asset,
    splitView: false,
    overlayOpen: false,
    viewer: null,
    readerHandle: { current: reader },
    readerActions: { onTogglePaneLayout: vi.fn(), savingPaneLayout: false },
    annotationTarget: null,
    mediaNavigation: { onNavigate: vi.fn(), canPrevious: false, canNext: false },
    onCloseReader: closeFromApp,
    onClosePreview: closeFromApp,
    onOpenAsset: vi.fn(),
  });

  const escape = findSheetClose(pane, asset);
  expect(escape).toBe(closeFromApp);
  await escape?.();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(1);
  expect(close).not.toHaveBeenCalled();
  await escape?.();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});
