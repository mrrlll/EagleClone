import { useEffect, useMemo, useRef, useState } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/react";
import { home } from "../app/useLibraryLocation";
import { organizerCollision } from "../explorer/Dragging";
import { Icon } from "../ui/Icon";
import type { TagGroup } from "../generated/TagGroup";
import type { Tag } from "./tagSort";

/** One tag: click to select, double-click to open its files, drag onto a group. */
export function TagRow({
  tag,
  owner,
  color,
  selected,
  dragNames,
  onClick,
  onOpen,
  onOpenInTab,
  onRename,
  onMenu,
}: {
  tag: Tag;
  owner: string;
  color?: string;
  selected: boolean;
  dragNames: string[];
  onClick: (event: React.MouseEvent) => void;
  onOpen: () => void;
  onOpenInTab?: () => void;
  onRename: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const type = onOpenInTab ? "location" : "tags";
  const data = useMemo(() => ({
    kind: type,
    names: dragNames,
    owner,
    location: { ...home, tag: tag.name },
  }), [type, dragNames, owner, tag.name]);
  const drag = useDraggable({ id: 'tag:' + owner + ':' + tag.name, type, data });
  return (
    <button
      ref={drag.ref}
      className={`tag-row${selected ? " selected" : ""}`}
      aria-pressed={selected}
      data-dragging={drag.isDragging || undefined}
      title={`${tag.name}（ダブルクリックでファイルを表示）`}
      onClick={onClick}
      onDoubleClick={onOpen}
      onMouseDown={(event) => {
        if (event.button === 1 && onOpenInTab) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && onOpenInTab) {
          event.preventDefault();
          onOpenInTab();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "F2") {
          e.preventDefault();
          onRename();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <span
        className="group-dot"
        style={color ? { background: color } : undefined}
      />
      <span className="tag-row-name">{tag.name}</span>
      <small>({tag.count.toLocaleString()})</small>
    </button>
  );
}

/** A group in the left list: a drop target for tags, draggable to reorder. */
export function GroupRow({
  group,
  owner,
  active,
  onSelect,
  onMenu,
  onRename,
  onDelete,
}: {
  group: TagGroup;
  owner: string;
  active: boolean;
  onSelect: () => void;
  onMenu: (x: number, y: number) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const dragData = useMemo(
    () => ({ kind: "group" as const, id: group.id, owner }),
    [group.id, owner],
  );
  const dropData = useMemo(() => ({ groupId: group.id, owner }), [group.id, owner]);
  const drag = useDraggable({ id: `group-drag:${owner}:${group.id}`, type: "group", data: dragData });
  // A row being dragged moves with the pointer, so it must not count as the
  // place it is dropped on.
  const drop = useDroppable({
    id: `group:${owner}:${group.id}`,
    accept: (source) => source.data.owner === owner,
    collisionDetector: organizerCollision,
    data: dropData,
    disabled: drag.isDragging,
  });
  return (
    <button
      ref={(element) => {
        drag.ref(element);
        drop.ref(element);
      }}
      className={`tag-group-row${active ? " active" : ""}`}
      data-drop-target={drop.isDropTarget || undefined}
      data-dragging={drag.isDragging || undefined}
      onClick={onSelect}
      onDoubleClick={onRename}
      onKeyDown={(e) => {
        if (e.key === "F2") {
          e.preventDefault();
          onRename();
        } else if (e.key === "Delete") {
          e.preventDefault();
          onDelete();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <span
        className="group-mark"
        style={group.color ? { color: group.color } : undefined}
      >
        <Icon name="tag" />
      </span>
      <span>{group.name}</span>
      <small>{group.tags.length.toLocaleString()}</small>
    </button>
  );
}

/**
 * A one-line editor that commits on Enter or a click elsewhere and cancels on
 * Escape. It does not commit on blur: focus can move briefly while the field
 * appears, and that must not end the edit.
 */
export function InlineEdit({
  label,
  value,
  onCommit,
  onCancel,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef({ draft, onCommit });
  latest.current = { draft, onCommit };
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
    });
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node))
        latest.current.onCommit(latest.current.draft);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, []);
  return (
    <input
      ref={ref}
      className="inline-edit"
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit(draft);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    />
  );
}
