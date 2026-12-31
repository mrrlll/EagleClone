import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import type { LibraryLocation } from "../app/useLibraryLocation";
import { DropButton, type DropTarget } from "./Dragging";

type CardProps = Omit<
  ComponentProps<"button">,
  "onClick" | "onDoubleClick" | "onContextMenu"
>;

/**
 * The「サブフォルダー」section above a list: a card per folder that a click
 * picks, a double click (or Enter) opens, and a right click picks and then
 * opens the menu for. Disk folders and collections fill in the rest.
 */
export function SubfolderGrid<T>({
  sectionKey,
  items,
  itemId,
  itemName,
  picked,
  editing,
  before,
  target,
  location,
  onOpenInTab,
  art,
  details,
  cardProps,
  renderEditor,
  onOpen,
  onPick,
  onContextMenu,
  onToggle,
}: {
  /** The folder shown: the section opens again when it changes. */
  sectionKey: string;
  items: T[];
  itemId: (item: T) => string;
  itemName: (item: T) => string;
  picked: string | null | undefined;
  editing: string | null | undefined;
  /** Placed above the section (the「サブフォルダの内容を表示」check). */
  before?: ReactNode;
  target: (item: T) => DropTarget;
  location?: (item: T) => LibraryLocation;
  onOpenInTab?: (item: T) => void;
  /** The picture, inside `.folder-art`. */
  art: (item: T) => ReactNode;
  /** A line under the name. */
  details?: (item: T) => ReactNode;
  cardProps?: (item: T) => CardProps;
  /** The card while its name is being edited; `art` is the same picture. */
  renderEditor: (item: T, art: ReactNode) => ReactNode;
  onOpen: (item: T) => void;
  onPick: (item: T) => void;
  onToggle?: () => void;
  onContextMenu: (event: React.MouseEvent, item: T) => void;
}) {
  const section = useRef<HTMLDetailsElement>(null);
  const hasPick = items.some((item) => itemId(item) === picked);
  useEffect(() => {
    if (!hasPick || !section.current) return;
    section.current.open = true;
    section.current
      .querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [hasPick, picked]);
  return (
    <div className="subfolder-area">
      {before}
      <details
        className="subfolder-section"
        open
        key={sectionKey}
        ref={section}
        onToggle={onToggle}
      >
        <summary>
          サブフォルダー <small>({items.length})</small>
        </summary>
        <div className="subfolder-grid">
          {items.map((item) => {
            const id = itemId(item);
            const name = itemName(item);
            const picture = <span className="folder-art">{art(item)}</span>;
            if (editing === id) return renderEditor(item, picture);
            return (
              <DropButton
                {...cardProps?.(item)}
                type="button"
                target={target(item)}
                location={onOpenInTab ? location?.(item) : undefined}
                onOpenInTab={onOpenInTab ? () => onOpenInTab(item) : undefined}
                key={id}
                className={
                  picked === id ? "subfolder-card selected" : "subfolder-card"
                }
                aria-label={`${name}を開く`}
                aria-pressed={picked === id}
                onDoubleClick={() => onOpen(item)}
                onContextMenu={(event) => {
                  onPick(item);
                  onContextMenu(event, item);
                }}
                // Enter (a click without a pointer) opens; a click picks.
                onClick={(event) => {
                  if (event.detail === 0) onOpen(item);
                  else onPick(item);
                }}
              >
                {picture}
                <strong>{name}</strong>
                {details?.(item)}
              </DropButton>
            );
          })}
        </div>
      </details>
    </div>
  );
}
