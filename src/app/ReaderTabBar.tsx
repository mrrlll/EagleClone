import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon";
import { readerTabShortcut, type ReaderTab, type ReaderTabState } from "./readerTabs";
import {
  readerTabPointerDestination, readerTabPointerMoved, type ReaderTabPointer,
} from "./readerTabPointer";
import "./readerTabBar.css";

export function ReaderTabBar({
  state, expanded, busy, onActivate, onClose, onReorder, onMenu,
}: {
  state: ReaderTabState;
  expanded: boolean;
  busy: boolean;
  onActivate: (key: string) => void;
  onClose: (key: string) => void;
  onReorder: (key: string, target: string) => void;
  onMenu: (event: React.MouseEvent | React.KeyboardEvent, tab: ReaderTab) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const pointer = useRef<ReaderTabPointer | null>(null);
  const suppressClick = useRef(false);
  const [target, setTarget] = useState<string>();
  const focused = useRef(false);
  const button = (key: string) => Array.from(
    strip.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? [],
  ).find((item) => item.dataset.tabKey === key);

  useLayoutEffect(() => {
    const active = state.active ? button(state.active) : null;
    active?.scrollIntoView({ inline: "nearest", block: "nearest" });
    if (focused.current && (document.activeElement === document.body ||
      strip.current?.contains(document.activeElement))) {
      (active ?? strip.current)?.focus({ preventScroll: true });
    }
  }, [state.active]);

  const reorder = useEffectEvent((key: string, to: string) => {
    if (!busy) onReorder(key, to);
  });
  useEffect(() => {
    const hit = (event: PointerEvent) => {
      const item = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>(".reader-tab[data-reader-key]");
      return item && strip.current?.contains(item) ? item.dataset.readerKey : undefined;
    };
    function finish(event?: PointerEvent, commit = false) {
      const drag = pointer.current;
      if (!drag || (event && drag.id !== event.pointerId)) return;
      pointer.current = null;
      if (!drag.moved) return;
      setTarget(undefined);
      const el = strip.current;
      if (el?.hasPointerCapture(drag.id)) el.releasePointerCapture(drag.id);
      const destination = readerTabPointerDestination(drag, event && commit ? hit(event) : undefined);
      if (destination) reorder(drag.key, destination);
    }
    const move = (event: PointerEvent) => {
      const drag = pointer.current;
      if (!drag || drag.id !== event.pointerId) return;
      if (!(event.buttons & 1)) return finish(event);
      if (!readerTabPointerMoved(drag, event)) return;
      if (!drag.moved) {
        drag.moved = true;
        suppressClick.current = true;
        strip.current?.setPointerCapture(drag.id);
      }
      event.preventDefault();
      setTarget(hit(event));
    };
    const up = (event: PointerEvent) => finish(event, true);
    const cancel = (event: PointerEvent) => finish(event);
    const blur = () => finish();
    const keys = (event: KeyboardEvent) => {
      if (!pointer.current?.moved) return;
      if (event.key !== "Escape" && !readerTabShortcut(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") finish();
    };
    const element = strip.current;
    element?.addEventListener("lostpointercapture", cancel);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", keys, true);
    return () => {
      element?.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", keys, true);
    };
  }, []);

  return (
    <div
      className="reader-tab-bar"
      role="tablist"
      aria-label="ファイルビューアーのタブ"
      aria-busy={busy}
      ref={strip}
      tabIndex={-1}
      data-reader-tab-drop
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        const item = event.target instanceof Element ? event.target.closest<HTMLElement>(".reader-tab") : null;
        const key = item?.dataset.readerKey;
        if (!key || busy || (event.target instanceof Element && event.target.closest(".reader-tab-close"))) return;
        pointer.current = { id: event.pointerId, key, x: event.clientX, y: event.clientY, moved: false };
      }}
      onClickCapture={(event) => {
        if (!suppressClick.current || event.detail === 0) return;
        suppressClick.current = false;
        event.stopPropagation();
        event.preventDefault();
      }}
      onFocus={() => { focused.current = true; }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          focused.current = false;
      }}
      onWheel={(event) => {
        if (event.ctrlKey || event.deltaX || !event.deltaY) return;
        const el = event.currentTarget;
        if (el.scrollWidth > el.clientWidth) el.scrollLeft += event.deltaY;
      }}
    >
      {!state.tabs.length && <span className="reader-tab-empty">ファイルをここにドロップして開く</span>}
      {state.tabs.map((tab, index) => (
        <div
          className="reader-tab"
          key={tab.key}
          data-selected={state.active === tab.key || undefined}
          data-reader-key={tab.key}
          data-reorder-target={target === tab.key || undefined}
          onContextMenu={(event) => onMenu(event, tab)}
        >
          <button
            type="button"
            role="tab"
            id={`reader-tab-${tab.key}`}
            data-tab-key={tab.key}
            aria-selected={state.active === tab.key}
            aria-controls={expanded && tab.asset ? `reader-tab-panel-${tab.key}` : undefined}
            tabIndex={state.active === tab.key ? 0 : -1}
            className="reader-tab-name"
            title={tab.name}
            onClick={() => onActivate(tab.key)}
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                onClose(tab.key);
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.altKey || event.metaKey) return;
              if (event.ctrlKey) {
                const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
                const target = state.tabs[index + direction];
                if (!busy && event.shiftKey && direction && target) {
                  event.preventDefault();
                  onReorder(tab.key, target.key);
                }
                return;
              }
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                onMenu(event, tab);
                return;
              }
              const length = state.tabs.length;
              const next = event.key === "ArrowLeft" ? (index + length - 1) % length :
                event.key === "ArrowRight" ? (index + 1) % length :
                event.key === "Home" ? 0 :
                event.key === "End" ? length - 1 : null;
              if (next === null || busy) return;
              event.preventDefault();
              const key = state.tabs[next].key;
              onActivate(key);
              button(key)?.focus({ preventScroll: true });
            }}
          >
            {tab.name}
          </button>
          <button
            type="button"
            className="reader-tab-close"
            aria-label={`${tab.name} を閉じる`}
            tabIndex={-1}
            disabled={busy}
            onClick={() => onClose(tab.key)}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}
