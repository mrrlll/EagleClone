import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { Icon } from "../Icon";
import { invoke } from "../ipc";
import type { LibraryView } from "../app/useLibraryLocation";

/** Kept in the library database, like the last location, so it follows the library. */
const STATE_KEY = "hidden-views";

/**
 * Fixed sidebar rows the user turned off from the right-click menu, as in
 * Eagle.
 */
export const useHiddenViews = create<{
  hidden: LibraryView[];
  toggle: (view: LibraryView) => void;
}>()((set, get) => ({
  hidden: [],
  toggle: (view) => {
    const hidden = get().hidden.includes(view)
      ? get().hidden.filter((v) => v !== view)
      : [...get().hidden, view];
    set({ hidden });
    invoke("save_ui_state", {
      key: STATE_KEY,
      value: JSON.stringify(hidden),
    }).catch(() => {
      // Only this session keeps the choice then; not worth an error.
    });
  },
}));

invoke("ui_state", { key: STATE_KEY })
  .then((raw) => {
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(value))
      useHiddenViews.setState({
        hidden: value.filter((v): v is LibraryView => typeof v === "string"),
      });
  })
  .catch(() => {
    // Nothing saved yet, or unreadable: every row shows.
  });

export type ViewRow = {
  view: LibraryView;
  icon: React.ComponentProps<typeof Icon>["name"];
  label: string;
};

/**
 * Rows that are always there: すべて and すべてのタグ (shown checked and greyed,
 * as in Eagle), and ゴミ箱, which has its own menu and is left out here.
 */
export const fixedViews = new Set<LibraryView>(["all", "tags"]);

/** The check list for turning the fixed rows on and off. Stays open on clicks. */
export function ViewsMenu({
  x,
  y,
  rows,
  onClose,
}: {
  x: number;
  y: number;
  rows: ViewRow[];
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const { hidden, toggle } = useHiddenViews();
  useLayoutEffect(() => {
    const rect = root.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({
      left: Math.max(6, Math.min(x, window.innerWidth - rect.width - 6)),
      top: Math.max(6, Math.min(y, window.innerHeight - rect.height - 6)),
    });
  }, [x, y]);
  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [onClose]);
  return createPortal(
    <div
      ref={root}
      className="catalog-context-menu views-menu"
      role="menu"
      aria-label="表示する項目"
      style={position}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="context-items">
        <div className="context-group">
          {rows
            .filter(({ view }) => view !== "trash")
            .map(({ view, icon, label }) => {
              const fixed = fixedViews.has(view);
              const shown = fixed || !hidden.includes(view);
              return (
                <button
                  key={view}
                  role="menuitemcheckbox"
                  aria-checked={shown}
                  disabled={fixed}
                  onClick={() => toggle(view)}
                >
                  <Icon name={icon} />
                  <span>{label}</span>
                  {shown && <Icon name="check" />}
                </button>
              );
            })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
