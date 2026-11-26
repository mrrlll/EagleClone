import { IconButton } from "../ui/IconButton";
import { actions, menuAction } from "../actions";
import { useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/Icon";
import { AppVersion } from "../ui/AppVersion";
import { ClipboardCapture } from "../dialogs/ClipboardCapture";
import { ScreenshotCapture } from "../dialogs/ScreenshotCapture";
import { usePluginCenter } from "../plugins/pluginCenterStore";
import { useSettings } from "../settings/settingsStore";
import type { MenuItem } from "../ui/ContextMenu";
import { isCommandPaletteShortcut } from "../ui/CommandPalette";
import { invoke } from "../ipc";
import { useDismiss } from "../ui/useDismiss";

export const settingsAction: MenuItem = {
  ...menuAction("settings", () => useSettings.getState().show()),
  label: "環境設定…",
  icon: "settings",
};

export const pluginCenterAction: MenuItem = {
  id: "plugin-center",
  label: "プラグイン…",
  icon: "puzzle",
  run: () => usePluginCenter.getState().show("all"),
};

/**
 * The ≡ button at the top left of the sidebar, as in Eagle: 環境設定 and the
 * app's own tools. The menu stays mounted while hidden, so the capture
 * dialogs it starts keep their state after it closes.
 */
export function AppMenu({
  onOpenPalette,
  clipboardCapture,
  screenshotCapture,
}: {
  onOpenPalette: () => void;
  clipboardCapture: Ref<() => void>;
  screenshotCapture: Ref<() => void>;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useDismiss(
    menu,
    (event) => {
      const escaped = "key" in event && event.key === "Escape";
      if (escaped) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      setOpen(false);
      if (escaped) button.current?.focus();
    },
    {
      enabled: open,
      anchorRef: button,
      alsoDismissOnKey: isCommandPaletteShortcut,
    },
  );
  return (
    <>
      <IconButton
        icon="menu"
        ref={button}
        label="メニュー"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          const rect = button.current!.getBoundingClientRect();
          setPosition({ left: rect.left, top: rect.bottom + 4 });
          setOpen(!open);
        }}
      />
      {createPortal(
        <div
          ref={menu}
          className="app-menu"
          data-tauri-drag-region="false"
          role="menu"
          aria-label="メニュー"
          hidden={!open}
          style={position}
          // Every item leaves the menu; dialogs open on their own.
          onClickCapture={() => setOpen(false)}
        >
          <button role="menuitem" onClick={onOpenPalette}>
            <Icon name="search" />
            コマンドパレット…
            <kbd>{actions.palette.shortcut.replaceAll(" ", "")}</kbd>
          </button>
          <button role="menuitem" onClick={() => void settingsAction.run?.()}>
            <Icon name="settings" />
            {settingsAction.label}
            <kbd>{settingsAction.shortcut}</kbd>
          </button>
          <hr />
          <ClipboardCapture ref={clipboardCapture} />
          <ScreenshotCapture ref={screenshotCapture} />
          <hr />
          <button
            role="menuitem"
            onClick={() => void pluginCenterAction.run?.()}
          >
            <Icon name="puzzle" />
            {pluginCenterAction.label}
          </button>
          <hr />
          <button role="menuitem" onClick={() => void invoke("quit_app")}>
            <Icon name="close" />
            EagleClone を終了
          </button>
          <hr />
          <div className="app-menu-version" role="presentation">
            <AppVersion />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
