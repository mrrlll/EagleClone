import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon";
import { useSettings, withValue } from "../settings/settingsStore";
import type { LibraryView } from "../app/useLibraryLocation";

/**
 * Fixed sidebar rows the user turned off, as in Eagle: from this right-click
 * menu (saved at once) or from 環境設定 → サイドバー. Both edit the same
 * saved setting.
 */
export function useHiddenViews() {
  const hidden = useSettings(
    (state) => state.saved.sidebar.hidden,
  ) as LibraryView[];
  const toggle = (view: LibraryView) => {
    const { saved, save } = useSettings.getState();
    const next = hidden.includes(view)
      ? hidden.filter((v) => v !== view)
      : [...hidden, view];
    useSettings.setState({
      saved: withValue(saved, "sidebar", "hidden", next),
    });
    save(withValue(saved, "sidebar", "hidden", next)).catch(() => {
      // Only this session keeps the choice then; not worth an error.
    });
  };
  return { hidden, toggle };
}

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
