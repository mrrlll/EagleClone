import { actions, menuAction } from "../actions";
import { useEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon";
import { ClipboardCapture } from "../ClipboardCapture";
import { ScreenshotCapture } from "../ScreenshotCapture";
import { usePluginCenter } from "../plugins/pluginCenterStore";
import { useSettings } from "../settings/settingsStore";
import type { MenuItem } from "../ContextMenu";
import { isCommandPaletteShortcut } from "../CommandPalette";
import { invoke } from "../ipc";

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
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target))
        setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (isCommandPaletteShortcut(event)) {
        setOpen(false);
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <>
      <button
        ref={button}
        aria-label="メニュー"
        title="メニュー"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          const rect = button.current!.getBoundingClientRect();
          setPosition({ left: rect.left, top: rect.bottom + 4 });
          setOpen(!open);
        }}
      >
        <Icon name="menu" />
      </button>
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
        </div>,
        document.body,
      )}
    </>
  );
}
