import type { RefObject } from "react";
import type { MenuItem } from "../ui/ContextMenu";
import { menuAction } from "../actions";
import { clipboardCaptureLabel } from "../dialogs/ClipboardCapture";
import { screenshotCaptureLabel } from "../dialogs/ScreenshotCapture";
import type { InspectorField } from "../inspector/sectionOrder";
import { pluginCenterAction, settingsAction } from "../sidebar/AppMenu";
import { sidebarRows } from "../sidebar/rows";
import type { Asset } from "../generated/Asset";
import { undoLibrary } from "./libraryUndo";

type View = (typeof sidebarRows)[number]["view"];

/** The commands the palette (Ctrl+K) offers besides places and files. */
export function paletteActions({
  newFolder,
  focusSearch,
  hasUndo,
  toggleInspector,
  focusInspector,
  selectedCount,
  singleAsset,
  canRate,
  rate,
  clipboardCapture,
  screenshotCapture,
  busy,
  choose,
  rescan,
  findDuplicates,
  showView,
}: {
  newFolder: MenuItem;
  focusSearch: () => void;
  hasUndo: boolean;
  toggleInspector: () => void;
  focusInspector: (field: InspectorField) => void;
  selectedCount: number;
  singleAsset: Asset | null;
  canRate: boolean;
  rate: (rating: number) => Promise<void>;
  clipboardCapture: RefObject<(() => void) | null>;
  screenshotCapture: RefObject<(() => void) | null>;
  busy: boolean;
  /** Registers files (`false`) or a source folder (`true`). */
  choose: (directory: boolean) => Promise<void>;
  rescan: () => Promise<void>;
  findDuplicates: () => Promise<void>;
  showView: (view: View) => void;
}): MenuItem[] {
  return [
    settingsAction,
    newFolder,
    {
      ...menuAction("search", () => {
        requestAnimationFrame(focusSearch);
      }),
      icon: "search",
    },
    {
      ...menuAction("undo", () => undoLibrary()),
      disabled: !hasUndo,
    },
    menuAction("inspector", toggleInspector),
    {
      ...menuAction("inspectorTags", () => focusInspector("tags")),
      disabled: selectedCount === 0,
    },
    {
      ...menuAction("inspectorNote", () => focusInspector("note")),
      disabled: !singleAsset,
    },
    {
      ...menuAction("inspectorName", () => focusInspector("name")),
      disabled: !singleAsset,
    },
    ...Array.from({ length: 6 }, (_, rating) => ({
      id: "rate-" + rating,
      label: rating ? "評価を " + rating + " に設定" : "評価を解除",
      shortcut: String(rating),
      disabled: !canRate,
      run: () => rate(rating),
    })),
    pluginCenterAction,
    {
      id: "clipboard-capture",
      label: clipboardCaptureLabel,
      icon: "copy",
      run: () => clipboardCapture.current?.(),
    },
    {
      id: "screenshot-capture",
      label: screenshotCaptureLabel,
      icon: "camera",
      run: () => screenshotCapture.current?.(),
    },
    {
      id: "register-files",
      label: "ファイルを追加…",
      icon: "plus",
      disabled: busy,
      run: () => choose(false),
    },
    {
      id: "register-folder",
      label: "参照元フォルダを追加…",
      icon: "folder",
      disabled: busy,
      run: () => choose(true),
    },
    {
      id: "rescan",
      label: "登録フォルダを再走査",
      icon: "refresh",
      disabled: busy,
      run: rescan,
    },
    {
      id: "duplicates",
      label: "重複ファイルを探す",
      icon: "search",
      disabled: busy,
      run: findDuplicates,
    },
    ...sidebarRows.map(({ view, label, icon }) => ({
      id: `view:${view}`,
      label,
      icon,
      detail: "ライブラリ",
      run: () => showView(view),
    })),
  ];
}
