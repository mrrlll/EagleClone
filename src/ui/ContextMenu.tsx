import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { matchesMenuItem, runMenuAction } from "./menuSearch";
import { useDismiss } from "./useDismiss";
export type MenuItem = {
  id: string;
  label: string;
  icon?: React.ComponentProps<typeof Icon>["name"];
  shortcut?: string;
  detail?: string;
  /** The label in the command palette, when the menu's would be unclear. */
  paletteLabel?: string;
  disabled?: boolean;
  danger?: boolean;
  /** Makes the item a checkbox that shows a check mark when on. */
  checked?: boolean;
  items?: MenuItem[];
  run?: () => void | Promise<void>;
};
export const ContextMenuPortal = createContext<HTMLElement | null>(null);

export function ContextMenu({
  x,
  y,
  title,
  groups,
  onClose,
  onError,
}: {
  x: number;
  y: number;
  title: string;
  groups: MenuItem[][];
  onClose: () => void;
  onError: (error: string) => void;
}) {
  const portal = useContext(ContextMenuPortal);
  const root = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(""),
    [stack, setStack] = useState<{ label: string; items: MenuItem[] }[]>([]),
    [position, setPosition] = useState({ left: x, top: y });
  const itemCount = groups.reduce((length, group) => length + group.length, 0);
  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    setPosition({
      left: Math.max(6, Math.min(x, window.innerWidth - rect.width - 6)),
      top: Math.max(6, Math.min(y, window.innerHeight - rect.height - 6)),
    });
  }, [x, y, stack, query, itemCount]);
  const dismiss = useCallback(
    (event: PointerEvent | KeyboardEvent) => {
      if ("key" in event) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (stack.length) {
          setStack((old) => old.slice(0, -1));
          setQuery("");
          return;
        }
      }
      onClose();
    },
    [onClose, stack.length],
  );
  useEffect(() => {
    const before = document.activeElement as HTMLElement;
    search.current?.focus();
    return () => {
      if (
        document.activeElement === document.body ||
        root.current?.contains(document.activeElement)
      )
        before?.isConnected && before.focus({ preventScroll: true });
    };
  }, [dismiss]);
  useDismiss(root, dismiss, { scope: dismiss });
  const current = stack.at(-1);
  const visible = (current ? [current.items] : groups).map((group) =>
    group.filter((item) => matchesMenuItem(item, query)),
  );
  function choose(item: MenuItem) {
    if (item.disabled) return;
    if (item.items) {
      setStack([...stack, { label: item.label, items: item.items }]);
      setQuery("");
      search.current?.focus();
    } else {
      onClose();
      runMenuAction(item, onError);
    }
  }
  return createPortal(
    <div
      ref={root}
      className="catalog-context-menu"
      data-context-menu-root
      role="menu"
      aria-label={title}
      style={position}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const items = [
          ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
            'button:is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)',
          ),
        ];
        const index = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          items[
            ((index < 0 ? (e.key === "ArrowDown" ? -1 : items.length) : index) +
              (e.key === "ArrowDown" ? 1 : -1) +
              items.length) %
              items.length
          ]?.focus();
        } else if (e.key === "Enter" && e.target === search.current) {
          e.preventDefault();
          items[0]?.click();
        } else if (e.key === "ArrowLeft" && stack.length) {
          e.preventDefault();
          setStack((old) => old.slice(0, -1));
          setQuery("");
        } else if (e.key === "ArrowRight" && index >= 0) {
          e.preventDefault();
          items[index]?.click();
        }
      }}
    >
      <div className="context-search">
        <Icon name="search" />
        <input
          ref={search}
          aria-label="メニューの操作を検索"
          placeholder="操作を検索…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {current ? (
        <button
          className="context-back"
          onClick={() => {
            setStack(stack.slice(0, -1));
            setQuery("");
          }}
        >
          <Icon name="back" />
          {current.label}
        </button>
      ) : (
        <div className="context-target" title={title}>
          {title}
        </div>
      )}
      <div className="context-items">
        {visible.map(
          (group, g) =>
            group.length > 0 && (
              <div className="context-group" key={g}>
                {group.map((item) => (
                  <button
                    role={
                      item.checked === undefined
                        ? "menuitem"
                        : "menuitemcheckbox"
                    }
                    aria-checked={item.checked}
                    key={item.id}
                    disabled={item.disabled}
                    className={item.danger ? "context-danger" : ""}
                    aria-haspopup={item.items ? "menu" : undefined}
                    onClick={() => choose(item)}
                  >
                    {item.checked ? (
                      <Icon name="check" />
                    ) : item.icon ? (
                      <Icon name={item.icon} />
                    ) : (
                      <span className="context-icon-space" />
                    )}
                    <span>
                      <span className="context-label">{item.label}</span>
                      {item.detail && (
                        <small className="context-detail">{item.detail}</small>
                      )}
                    </span>
                    {item.shortcut && <small>{item.shortcut}</small>}
                    {item.items && <Icon name="chevron" />}
                  </button>
                ))}
              </div>
            ),
        )}
        {!visible.some((group) => group.length) && (
          <p className="context-empty">一致する操作はありません</p>
        )}
      </div>
    </div>,
    portal ?? document.body,
  );
}
