import { queryKeys } from "../queryKeys";
import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";
import { RuleValue } from "./RuleValue";
import {
  emptyGroup,
  fields,
  groupProblem,
  newRow,
  toFilter,
  toRows,
  withOp,
  type FieldId,
  type Group,
  type Row,
} from "./rules";
import "./smart-folder.css";

function GroupEditor({
  group,
  onChange,
  onRemove,
  tags,
  folders,
}: {
  group: Group;
  onChange: (group: Group) => void;
  /** Present for a nested group, which can be removed as a whole. */
  onRemove?: () => void;
  tags: string[];
  folders: Collection[];
}) {
  const replace = (index: number, item: Row | Group | null) =>
    onChange({
      ...group,
      items: group.items.flatMap((old, i) =>
        i === index ? (item ? [item] : []) : [old],
      ),
    });
  const insert = (index: number, item: Row | Group) =>
    onChange({
      ...group,
      items: [
        ...group.items.slice(0, index + 1),
        item,
        ...group.items.slice(index + 1),
      ],
    });
  return (
    <div className={onRemove ? "rule-group nested" : "rule-group"}>
      <div className="rule-match">
        <span>以下</span>
        <select
          aria-label="条件の結合"
          value={group.match}
          onChange={(e) =>
            onChange({ ...group, match: e.target.value as Group["match"] })
          }
        >
          <option value="all">すべて</option>
          <option value="any">いずれか</option>
        </select>
        <span>の条件を</span>
        <select
          aria-label="一致の向き"
          value={group.negate ? "exclude" : "include"}
          onChange={(e) =>
            onChange({ ...group, negate: e.target.value === "exclude" })
          }
        >
          <option value="include">満たす</option>
          <option value="exclude">満たさない</option>
        </select>
        <span className="rule-match-actions">
          <button
            type="button"
            className="rule-icon"
            aria-label={onRemove ? "条件グループを削除" : "条件をすべて削除"}
            title={onRemove ? "グループを削除" : "条件をすべて削除"}
            disabled={!onRemove && !group.items.length}
            onClick={onRemove ?? (() => onChange({ ...group, items: [] }))}
          >
            −
          </button>
          <button
            type="button"
            className="rule-icon"
            aria-label="条件を追加"
            title="条件を追加"
            onClick={() =>
              onChange({ ...group, items: [...group.items, newRow("name")] })
            }
          >
            +
          </button>
        </span>
      </div>
      {group.items.map((item, index) =>
        item.type === "group" ? (
          <GroupEditor
            key={index}
            group={item}
            onChange={(next) => replace(index, next)}
            onRemove={() => replace(index, null)}
            tags={tags}
            folders={folders}
          />
        ) : (
          <div key={index} className="rule-row">
            {item.field === "legacy" ? (
              <span className="rule-field">保存済み</span>
            ) : (
              <>
                <select
                  className="rule-field"
                  aria-label="条件の項目"
                  value={item.field}
                  onChange={(e) =>
                    replace(index, newRow(e.target.value as FieldId))
                  }
                >
                  {fields.map((field) => (
                    <option key={field.id} value={field.id}>
                      {field.label}
                    </option>
                  ))}
                </select>
                <select
                  className="rule-op"
                  aria-label="条件の演算子"
                  value={item.op}
                  onChange={(e) => replace(index, withOp(item, e.target.value))}
                >
                  {fields
                    .find((field) => field.id === item.field)
                    ?.ops.map(([op, label]) => (
                      <option key={op} value={op}>
                        {label}
                      </option>
                    ))}
                </select>
              </>
            )}
            <div className="rule-value">
              <RuleValue
                row={item}
                onChange={(next) => replace(index, next)}
                tags={tags}
                folders={folders}
              />
            </div>
            <button
              type="button"
              className="rule-icon"
              aria-label="この条件を削除"
              title="条件を削除"
              onClick={() => replace(index, null)}
            >
              −
            </button>
            <button
              type="button"
              className="rule-icon"
              aria-label="この下に条件を追加"
              title="条件を追加"
              onClick={() => insert(index, newRow("name"))}
            >
              +
            </button>
          </div>
        ),
      )}
      <div className="rule-add">
        {!onRemove && (
          <button
            type="button"
            onClick={() =>
              onChange({
                ...group,
                items: [
                  ...group.items,
                  {
                    ...emptyGroup(group.match === "all" ? "any" : "all"),
                    items: [newRow("name")],
                  },
                ],
              })
            }
          >
            + 条件グループを追加
          </button>
        )}
      </div>
    </div>
  );
}

/** Creates or edits a smart folder: a named, saved set of rules. */
export function SmartFolderDialog({
  collection,
  initial,
  onClose,
  onSaved,
}: {
  collection?: Collection;
  initial?: Filter;
  onClose: () => void;
  onSaved: (collection: Collection) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(collection?.name ?? "");
  const [group, setGroup] = useState<Group>(() => {
    const rows = toRows(collection?.filter ?? initial);
    return rows.items.length ? rows : { ...rows, items: [newRow("name")] };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
  const problem = group.items.length
    ? groupProblem(group)
    : "条件を1つ以上追加してください";
  const filter = useMemo(() => toFilter(group), [group]);
  // Count only after typing pauses, so each keystroke is not a library scan.
  const [settled, setSettled] = useState(filter);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(filter), 250);
    return () => clearTimeout(timer);
  }, [filter]);
  const count = useQuery({
    queryKey: queryKeys.assetSmartFolderPreview(settled),
    queryFn: () => invoke("count_assets", { filter: settled }),
    enabled: !problem,
    retry: false,
  });
  async function save() {
    setBusy(true);
    setError("");
    try {
      const saved = await invoke("save_collection", {
        collection: {
          id: collection?.id ?? "",
          name,
          parent_id: collection?.parent_id ?? null,
          filter,
        },
      });
      await Promise.all(
        [queryKeys.collections(), queryKeys.assets()].map((key) =>
          qc.invalidateQueries({ queryKey: key }),
        ),
      );
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="smart-dialog"
          aria-describedby={undefined}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <Dialog.Title>
            {collection ? "スマートフォルダを編集" : "新しいスマートフォルダ"}
          </Dialog.Title>
          <Dialog.Close
            className="dialog-x"
            aria-label="閉じる"
            disabled={busy}
          >
            ×
          </Dialog.Close>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!problem && !busy) void save();
            }}
          >
            <label className="smart-name">
              スマートフォルダ名
              <input
                autoFocus
                required
                maxLength={256}
                placeholder="スマートフォルダ名"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <p className="smart-description">
              スマートフォルダは、条件に一致するファイルを自動で集めます。条件はあとから変更できます。
            </p>
            <div
              className="smart-rules"
              onKeyDown={(e) => {
                // Enter while editing a rule should not save a half-built folder.
                if (e.key === "Enter" && e.target instanceof HTMLInputElement)
                  e.preventDefault();
              }}
            >
              <GroupEditor
                group={group}
                onChange={setGroup}
                tags={tagNames}
                folders={folders}
              />
            </div>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <footer className="smart-footer">
              <span className="smart-count" role="status">
                {problem
                  ? problem
                  : count.isError
                    ? `条件を確認してください: ${String(count.error)}`
                    : count.data == null || settled !== filter
                      ? "件数を確認しています…"
                      : `一致するファイル ${count.data.toLocaleString()} 件`}
              </span>
              <button
                type="submit"
                className="primary"
                disabled={busy || !!problem || !name.trim()}
              >
                {busy ? "保存中…" : collection ? "保存" : "フォルダの作成"}
              </button>
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
