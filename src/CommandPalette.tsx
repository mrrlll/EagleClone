import { matchesShortcut } from "./actions";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { MenuItem } from "./ContextMenu";
import { Icon } from "./Icon";
import {
  matchesMenuText,
  normalizeMenuText,
  runMenuAction,
} from "./menuSearch";
import "./command-palette.css";

export type PaletteItem = MenuItem & { detail?: string };

const resultLimit = 80;

const recentKey = "eagleclone.palette.recent";
const itemKey = ({ id, label, detail }: PaletteItem) =>
  JSON.stringify([id, label, detail]);

function recentItems(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return Array.isArray(value)
      ? value
          .filter((item): item is string => typeof item === "string")
          .slice(0, 20)
      : [];
  } catch {
    // The palette still works when local preferences are unavailable.
    return [];
  }
}

export function paletteMatches(
  items: PaletteItem[],
  query: string,
  recent: string[] = [],
) {
  const needle = normalizeMenuText(query);
  const priority = new Map(recent.map((key, index) => [key, index]));
  const ordered = priority.size
    ? [...items].sort(
        (a, b) =>
          (priority.get(itemKey(a)) ?? Infinity) -
          (priority.get(itemKey(b)) ?? Infinity),
      )
    : items;
  const exact: PaletteItem[] = [];
  const others: PaletteItem[] = [];
  for (const item of ordered) {
    if (item.disabled || !item.run) continue;
    if (needle && normalizeMenuText(item.label) === needle) exact.push(item);
    else if (
      others.length < resultLimit &&
      matchesMenuText(needle, item.label, item.detail ?? "")
    )
      others.push(item);
  }
  return [...exact, ...others].slice(0, resultLimit);
}

export function isCommandPaletteShortcut(
  event: Parameters<typeof matchesShortcut>[1],
) {
  return matchesShortcut("palette", event);
}

export function CommandPalette({
  items,
  loading,
  loadError,
  onClose,
  onError,
}: {
  items: PaletteItem[];
  loading: boolean;
  loadError: string | null;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const active = useRef<HTMLDivElement>(null);
  const [recent] = useState(recentItems);
  const matches = useMemo(
    () => paletteMatches(items, query, recent),
    [items, query, recent],
  );
  const index = Math.min(cursor, matches.length - 1);
  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [index, matches[index]?.id]);

  function choose(item: PaletteItem) {
    const key = itemKey(item);
    try {
      localStorage.setItem(
        recentKey,
        JSON.stringify(
          [key, ...recent.filter((entry) => entry !== key)].slice(0, 20),
        ),
      );
    } catch {
      // Recent items are only a convenience.
    }
    onClose();
    runMenuAction(item, onError);
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="command-palette"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement instanceof HTMLElement)
              previousFocus.current = document.activeElement;
            input.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (
              document.activeElement === document.body &&
              previousFocus.current?.isConnected
            )
              previousFocus.current.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229)
              event.preventDefault();
          }}
        >
          <Dialog.Title>コマンドパレット</Dialog.Title>
          <input
            ref={input}
            role="combobox"
            aria-label="移動先や操作を検索"
            aria-controls={list}
            aria-expanded="true"
            aria-activedescendant={index >= 0 ? `${list}-${index}` : undefined}
            placeholder="移動先や操作を検索…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (matches.length)
                  setCursor(
                    (index +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      matches.length) %
                      matches.length,
                  );
              } else if (event.key === "Enter" && index >= 0) {
                event.preventDefault();
                choose(matches[index]);
              }
            }}
          />
          <div
            id={list}
            role="listbox"
            aria-label="検索結果"
            aria-busy={loading}
          >
            {matches.map((item, i) => (
              <div
                key={`${item.id}:${item.label}`}
                ref={i === index ? active : undefined}
                id={`${list}-${i}`}
                role="option"
                aria-selected={i === index}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(item)}
              >
                {item.icon && <Icon name={item.icon} />}
                <span>{item.label}</span>
                {item.detail && (
                  <small title={item.detail}>{item.detail}</small>
                )}
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </div>
            ))}
          </div>
          {loadError ? (
            <p role="status">{loadError}</p>
          ) : !matches.length ? (
            <p role="status">
              {loading ? "移動先を読み込み中…" : "一致する項目はありません"}
            </p>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
