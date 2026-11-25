import { queryKeys } from "../queryKeys";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import { RuleValue } from "../smart/RuleValue";
import {
  fields,
  kindLabels,
  newRow,
  rowProblem,
  shapeLabels,
  withOp,
  type FieldId,
  type Row,
} from "../smart/rules";
import type { Collection } from "../generated/Collection";
import type { MediaKind } from "../generated/MediaKind";
import type { Shape } from "../generated/Shape";
import "./filter-bar.css";

/** Always shown, in Eagle's order. Other conditions are added from "+". */
const pinned: { field: FieldId; label: string }[] = [
  { field: "color", label: "カラー" },
  { field: "tags", label: "タグ" },
  { field: "folders", label: "フォルダー" },
  { field: "shape", label: "形" },
  { field: "rating", label: "評価" },
  { field: "kinds", label: "タイプ" },
];
const extra: FieldId[] = [
  "formats",
  "added",
  "modified",
  "size",
  "width",
  "height",
  "duration",
  "name",
  "note",
  "missing",
];
const swatches = [
  "#e5484d",
  "#f76b15",
  "#ffc53d",
  "#46a758",
  "#12a594",
  "#0090ff",
  "#6e56cf",
  "#d6409f",
  "#ffffff",
  "#8b8d98",
  "#1c1c1f",
  "#8e6c4a",
];

const fieldLabel = (field: FieldId) =>
  pinned.find((p) => p.field === field)?.label ??
  fields.find((f) => f.id === field)?.label ??
  field;

/** Short text for an active pill, such as "背景、資料" or "★3 以上". */
function summary(row: Row, folders: Collection[]): string {
  const op = fields
    .find((f) => f.id === row.field)
    ?.ops.find(([id]) => id === row.op)?.[1];
  const list = (values: string[]) => values.join("、");
  switch (row.field) {
    case "color":
      return "";
    case "tags":
    case "folders":
    case "formats": {
      if (row.op === "empty" || row.op === "not_empty") return op ?? "";
      const names =
        row.field === "folders"
          ? row.list.map((id) => folders.find((f) => f.id === id)?.name ?? "?")
          : row.list;
      return row.op === "any" ? list(names) : `${list(names)} ${op}`;
    }
    case "kinds":
      return `${list(row.list.map((k) => kindLabels[k as MediaKind]))}${row.op === "none" ? " 以外" : ""}`;
    case "shape":
      return `${shapeLabels[row.list[0] as Shape]}${row.op === "is_not" ? " 以外" : ""}`;
    case "rating":
      return row.op === "between"
        ? `★${row.min}〜${row.max}`
        : `★${row.min} ${op}`;
    case "added":
    case "modified":
      return row.op === "between"
        ? `${new Date(row.min).toLocaleDateString("ja-JP")}〜`
        : `${row.min}${op}`;
    case "missing":
      return op ?? "";
    case "name":
    case "note":
      return row.op === "empty" || row.op === "not_empty"
        ? (op ?? "")
        : `「${row.text}」${op}`;
    default:
      return row.op === "between"
        ? `${row.min}〜${row.max}`
        : `${row.min} ${op}`;
  }
}

function Popover({
  anchor,
  onClose,
  children,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor?.contains(target))
        close.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [anchor]);
  const box = anchor?.getBoundingClientRect();
  return (
    <div
      ref={ref}
      className="filter-popover"
      role="dialog"
      aria-modal="false"
      style={{
        left: Math.min(box?.left ?? 0, window.innerWidth - 340),
        top: (box?.bottom ?? 0) + 6,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Eagle-style filter bar under the toolbar. Each pill is one condition; only
 * complete conditions take part in the search.
 */
export function FilterBar({
  rows,
  onChange,
  onSaveAsSmartFolder,
}: {
  rows: Row[];
  onChange: (rows: Row[]) => void;
  onSaveAsSmartFolder: () => void;
}) {
  const [open, setOpen] = useState<FieldId | "more" | null>(null);
  const anchors = useRef(new Map<string, HTMLElement>());
  const tags = useQuery({
    queryKey: queryKeys.tags(),
    queryFn: () => invoke("list_tags"),
  });
  const collections = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  const tagNames = useMemo(
    () => (tags.data ?? []).map((tag) => tag.name),
    [tags.data],
  );
  const folders = useMemo(
    () => (collections.data ?? []).filter((c) => !c.filter),
    [collections.data],
  );
  const rowFor = (field: FieldId) => rows.find((row) => row.field === field);
  const update = (row: Row) =>
    onChange(
      rows.some((r) => r.field === row.field)
        ? rows.map((r) => (r.field === row.field ? row : r))
        : [...rows, row],
    );
  const remove = (field: FieldId) =>
    onChange(rows.filter((row) => row.field !== field));
  function close() {
    // An incomplete condition left behind would look active but filter nothing.
    const editing = open && open !== "more" ? rowFor(open) : undefined;
    if (editing && rowProblem(editing)) remove(editing.field);
    setOpen(null);
  }
  const visible: FieldId[] = [
    ...pinned.map((p) => p.field),
    ...rows
      .map((r) => r.field)
      .filter((f) => !pinned.some((p) => p.field === f)),
  ];
  const active = rows.filter((row) => !rowProblem(row));
  const editing = open && open !== "more" ? rowFor(open) : undefined;
  return (
    <div className="filter-bar" role="toolbar" aria-label="フィルター">
      {visible.map((field) => {
        const row = rowFor(field);
        const on = !!row && !rowProblem(row);
        return (
          <span
            key={field}
            className={`filter-pill${on ? " active" : ""}${open === field ? " open" : ""}`}
            ref={(element) => {
              if (element) anchors.current.set(field, element);
            }}
          >
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open === field}
              onClick={() => {
                if (open === field) return close();
                if (!row) update(newRow(field));
                setOpen(field);
              }}
            >
              {field === "color" ? (
                <span
                  className="color-wheel"
                  style={on ? { background: row!.text } : undefined}
                />
              ) : field === "tags" ? (
                <Icon name="tag" />
              ) : field === "folders" ? (
                <Icon name="folder" />
              ) : field === "rating" ? (
                <Icon name="star" />
              ) : field === "kinds" ? (
                <Icon name="grid" />
              ) : field === "shape" ? (
                <Icon name="masonry" />
              ) : null}
              <span>{fieldLabel(field)}</span>
              {on && summary(row!, folders) && (
                <small>{summary(row!, folders)}</small>
              )}
            </button>
            {on && (
              <button
                type="button"
                className="filter-pill-clear"
                aria-label={`${fieldLabel(field)}の条件を外す`}
                onClick={() => remove(field)}
              >
                ×
              </button>
            )}
          </span>
        );
      })}
      <span
        className="filter-pill"
        ref={(element) => {
          if (element) anchors.current.set("more", element);
        }}
      >
        <button
          type="button"
          aria-label="条件を追加"
          title="条件を追加"
          aria-expanded={open === "more"}
          onClick={() => (open === "more" ? close() : setOpen("more"))}
        >
          <Icon name="plus" />
        </button>
      </span>
      <span className="toolbar-spacer" />
      {active.length > 0 && (
        <>
          <button
            type="button"
            className="filter-bar-action"
            onClick={onSaveAsSmartFolder}
          >
            スマートフォルダとして保存
          </button>
          <button
            type="button"
            className="filter-bar-action"
            onClick={() => onChange([])}
          >
            すべて解除
          </button>
        </>
      )}
      {open === "more" && (
        <Popover anchor={anchors.current.get("more") ?? null} onClose={close}>
          <div className="filter-more">
            {extra
              .filter((field) => !rowFor(field))
              .map((field) => (
                <button
                  key={field}
                  type="button"
                  onClick={() => {
                    update(newRow(field));
                    setOpen(field);
                  }}
                >
                  {fieldLabel(field)}
                </button>
              ))}
          </div>
        </Popover>
      )}
      {editing && (
        <Popover
          anchor={anchors.current.get(editing.field) ?? null}
          onClose={close}
        >
          <div className="filter-editor">
            <strong>{fieldLabel(editing.field)}</strong>
            {editing.field === "color" && (
              <div className="color-swatches" role="group" aria-label="色">
                {swatches.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={hex}
                    aria-pressed={editing.text === hex}
                    style={{ background: hex }}
                    onClick={() => update({ ...editing, text: hex })}
                  />
                ))}
              </div>
            )}
            {(fields.find((f) => f.id === editing.field)?.ops.length ?? 0) >
              1 && (
              <select
                aria-label="条件の演算子"
                value={editing.op}
                onChange={(e) => update(withOp(editing, e.target.value))}
              >
                {fields
                  .find((f) => f.id === editing.field)
                  ?.ops.map(([op, label]) => (
                    <option key={op} value={op}>
                      {label}
                    </option>
                  ))}
              </select>
            )}
            <div className="rule-value">
              <RuleValue
                row={editing}
                onChange={update}
                tags={tagNames}
                folders={folders}
              />
            </div>
            {rowProblem(editing) && (
              <small className="filter-hint">{rowProblem(editing)}</small>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}
