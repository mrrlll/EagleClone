import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import type { ConfirmRequest } from "../app/ConfirmDialog";
import type { TagGroup } from "../generated/TagGroup";
import "./tags.css";

/** Heading letter for the index: A–Z, the kana row, or "#" for the rest. */
function initial(name: string): string {
  const first = name.normalize("NFKC").charAt(0).toUpperCase();
  if (/[A-Z]/.test(first)) return first;
  const kana = first.normalize("NFKD").charAt(0);
  const rows = "あかさたなはまやらわ";
  const hira = kana.replace(/[ァ-ヶ]/, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0x60),
  );
  // Hiragana code points follow the 五十音 order, so the row is the last row
  // head at or before the character. Voiced marks were split off by NFKD.
  if (/[ぁ-ゖ]/.test(hira))
    return [...rows].filter((head) => head <= hira).at(-1) ?? "あ";
  return /[0-9]/.test(first) ? "0-9" : "#";
}

/** Colours offered for tag groups. */
const groupColors = [
  "#e5484d",
  "#f76b15",
  "#ffc53d",
  "#46a758",
  "#12a594",
  "#0090ff",
  "#6e56cf",
  "#d6409f",
];
/** "all", "ungrouped", or a group id. */
type Scope = string;

/** "すべてのタグ": tags by initial with counts, tag groups on the left. */
export function TagManager({
  onOpenTag,
  onConfirm,
  onError,
}: {
  onOpenTag: (tag: string) => void;
  onConfirm: (request: ConfirmRequest) => void;
  onError: (message: string) => void;
}) {
  const qc = useQueryClient();
  const tags = useQuery({
    queryKey: ["tags"],
    queryFn: () => invoke("list_tags"),
  });
  const tagGroups = useQuery({
    queryKey: ["tagGroups"],
    queryFn: () => invoke("tag_groups"),
  });
  const [text, setText] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [groupDialog, setGroupDialog] = useState<TagGroup | "new" | null>(null);
  const [menu, setMenu] = useState<{
    tag: string;
    x: number;
    y: number;
  } | null>(null);
  const allGroups = tagGroups.data ?? [];
  const grouped = useMemo(
    () => new Set(allGroups.flatMap((group) => group.tags)),
    [allGroups],
  );
  const current = allGroups.find((group) => group.id === scope);
  // A group that was deleted elsewhere falls back to every tag.
  const effectiveScope =
    scope === "all" || scope === "ungrouped" || current ? scope : "all";
  const visible = useMemo(() => {
    const query = text.normalize("NFKC").toLocaleLowerCase();
    const members = current ? new Set(current.tags) : null;
    return (tags.data ?? []).filter(
      (tag) =>
        (!query ||
          tag.name.normalize("NFKC").toLocaleLowerCase().includes(query)) &&
        (effectiveScope === "all" ||
          (effectiveScope === "ungrouped"
            ? !grouped.has(tag.name)
            : members?.has(tag.name))),
    );
  }, [tags.data, text, effectiveScope, current, grouped]);
  const sections = useMemo(() => {
    const map = new Map<string, { name: string; count: number }[]>();
    for (const tag of visible) {
      const key = initial(tag.name);
      map.set(key, [...(map.get(key) ?? []), tag]);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b, "ja"),
    );
  }, [visible]);
  const names = new Set((tags.data ?? []).map((tag) => tag.name));
  /** Each tag's group colour, from the first group that holds it. */
  const colorOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of allGroups)
      for (const tag of group.tags)
        if (group.color && !map.has(tag)) map.set(tag, group.color);
    return map;
  }, [allGroups]);
  async function refresh() {
    await Promise.all(
      ["tags", "tagGroups", "assets", "collections", "singleAsset"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  async function toggleMembership(group: TagGroup, tag: string) {
    try {
      await invoke("assign_tag_group", {
        id: group.id,
        tags: [tag],
        remove: group.tags.includes(tag),
      });
      await qc.invalidateQueries({ queryKey: ["tagGroups"] });
    } catch (e) {
      onError(String(e));
    }
  }
  const total = tags.data?.length ?? 0;
  const ungroupedCount = (tags.data ?? []).filter(
    (tag) => !grouped.has(tag.name),
  ).length;
  return (
    <section className="tag-manager" aria-label="すべてのタグ">
      <nav className="tag-groups" aria-label="タググループ">
        <button
          className={effectiveScope === "all" ? "active" : ""}
          onClick={() => setScope("all")}
        >
          <Icon name="tag" />
          <span>すべてのタグ</span>
          <small>{total.toLocaleString()}</small>
        </button>
        <button
          className={effectiveScope === "ungrouped" ? "active" : ""}
          onClick={() => setScope("ungrouped")}
        >
          <Icon name="tag" />
          <span>グループなし</span>
          <small>{ungroupedCount.toLocaleString()}</small>
        </button>
        <div className="tag-groups-heading">
          <span>タググループ</span>
          <button
            aria-label="タググループを作成"
            title="タググループを作成"
            onClick={() => setGroupDialog("new")}
          >
            <Icon name="plus" />
          </button>
        </div>
        {allGroups.length === 0 && !tagGroups.isPending && (
          <p className="tag-groups-empty">
            関連するタグをまとめて、一覧を整理できます
          </p>
        )}
        {allGroups.map((group) => (
          <div key={group.id} className="tag-group-row">
            <button
              className={effectiveScope === group.id ? "active" : ""}
              onClick={() => setScope(group.id)}
              onDoubleClick={() => setGroupDialog(group)}
            >
              <span
                className="group-dot"
                style={group.color ? { background: group.color } : undefined}
              />
              <span>{group.name}</span>
              <small>{group.tags.length.toLocaleString()}</small>
            </button>
            <button
              className="tag-group-edit"
              aria-label={`${group.name}を編集`}
              title="グループを編集"
              onClick={() => setGroupDialog(group)}
            >
              <Icon name="edit" />
            </button>
          </div>
        ))}
      </nav>
      <div className="tag-manager-main">
        <div className="tag-manager-head">
          <div className="tag-manager-search">
            <Icon name="search" />
            <input
              aria-label="タグを検索"
              placeholder="タグを検索"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <small>
            {current ? `${current.name}: ` : ""}
            {visible.length.toLocaleString()} 個のタグ
          </small>
        </div>
        {(tags.isError || tagGroups.isError) && (
          <p role="alert" className="error">
            {String(tags.error ?? tagGroups.error)}
          </p>
        )}
        {!tags.isPending && sections.length === 0 && (
          <p className="tag-manager-empty">
            {!total
              ? "まだタグがありません。インスペクターからファイルにタグを付けられます。"
              : current && !current.tags.length
                ? "このグループにはまだタグがありません。タグの「グループ」ボタンから追加できます。"
                : "一致するタグはありません"}
          </p>
        )}
        <div className="tag-manager-body">
          {sections.map(([key, items]) => (
            <section key={key} className="tag-group" aria-label={key}>
              <h3>{key}</h3>
              <div className="tag-chips">
                {items.map((tag) => (
                  <span key={tag.name} className="tag-chip">
                    <button
                      className="tag-chip-name"
                      title="このタグのファイルを表示（ダブルクリックで名前を変更）"
                      onClick={() => onOpenTag(tag.name)}
                      onDoubleClick={() => setEditing(tag.name)}
                    >
                      {colorOf.has(tag.name) && (
                        <span
                          className="group-dot"
                          style={{ background: colorOf.get(tag.name) }}
                        />
                      )}
                      {tag.name}
                      <small>{tag.count.toLocaleString()}</small>
                    </button>
                    <button
                      className="tag-chip-action"
                      aria-label={`${tag.name}のグループ`}
                      title="グループに追加・外す"
                      onClick={(e) => {
                        const box = e.currentTarget.getBoundingClientRect();
                        setMenu({
                          tag: tag.name,
                          x: box.left,
                          y: box.bottom + 4,
                        });
                      }}
                    >
                      <Icon name="collection" />
                    </button>
                    <button
                      className="tag-chip-action"
                      aria-label={`${tag.name}の名前を変更`}
                      title="名前を変更・統合"
                      onClick={() => setEditing(tag.name)}
                    >
                      <Icon name="edit" />
                    </button>
                    <button
                      className="tag-chip-action"
                      aria-label={`${tag.name}を削除`}
                      title="タグを削除"
                      onClick={() =>
                        onConfirm({
                          title: "タグを削除",
                          message: `「${tag.name}」を ${tag.count.toLocaleString()} 件のファイルから外します。ファイル自体は残ります。`,
                          action: "削除する",
                          danger: true,
                          run: () =>
                            invoke("delete_tag", { name: tag.name }).then(
                              refresh,
                            ),
                        })
                      }
                    >
                      <Icon name="trash" />
                    </button>
                  </span>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      {menu && (
        <GroupMenu
          tag={menu.tag}
          x={menu.x}
          y={menu.y}
          groups={allGroups}
          onToggle={(group) => void toggleMembership(group, menu.tag)}
          onCreate={() => {
            setMenu(null);
            setGroupDialog("new");
          }}
          onClose={() => setMenu(null)}
        />
      )}
      {editing && (
        <RenameDialog
          from={editing}
          existing={names}
          onClose={() => setEditing(null)}
          onRename={(to) =>
            invoke("rename_tag", { from: editing, to }).then(refresh)
          }
        />
      )}
      {groupDialog && (
        <GroupDialog
          group={groupDialog === "new" ? null : groupDialog}
          onClose={() => setGroupDialog(null)}
          onSaved={async (group) => {
            await qc.invalidateQueries({ queryKey: ["tagGroups"] });
            setScope(group.id);
          }}
          onDeleted={async () => {
            await qc.invalidateQueries({ queryKey: ["tagGroups"] });
            setScope("all");
          }}
        />
      )}
    </section>
  );
}

/** Checklist of groups for one tag, opened from the chip's group button. */
function GroupMenu({
  tag,
  x,
  y,
  groups,
  onToggle,
  onCreate,
  onClose,
}: {
  tag: string;
  x: number;
  y: number;
  groups: TagGroup[];
  onToggle: (group: TagGroup) => void;
  onCreate: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      className="tag-group-menu"
      role="menu"
      aria-label={`${tag}のグループ`}
      style={{ left: Math.min(x, window.innerWidth - 240), top: y }}
    >
      {groups.map((group) => (
        <button
          key={group.id}
          role="menuitemcheckbox"
          aria-checked={group.tags.includes(tag)}
          onClick={() => onToggle(group)}
        >
          <span className="tag-group-check">
            {group.tags.includes(tag) ? "✓" : ""}
          </span>
          <span
            className="group-dot"
            style={group.color ? { background: group.color } : undefined}
          />
          <span>{group.name}</span>
        </button>
      ))}
      <button role="menuitem" className="tag-group-new" onClick={onCreate}>
        <Icon name="plus" />
        <span>新しいグループ…</span>
      </button>
    </div>
  );
}

/** Creates, renames, recolours or deletes a tag group. */
function GroupDialog({
  group,
  onClose,
  onSaved,
  onDeleted,
}: {
  group: TagGroup | null;
  onClose: () => void;
  onSaved: (group: TagGroup) => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const [name, setName] = useState(group?.name ?? "");
  const [color, setColor] = useState<string | null>(group?.color ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  async function act(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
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
        <Dialog.Content className="operation-dialog tag-group-dialog">
          <Dialog.Title>
            {group ? "タググループを編集" : "新しいタググループ"}
          </Dialog.Title>
          <Dialog.Description>
            グループはタグ一覧の整理用です。ファイルに付いたタグは変わりません。
          </Dialog.Description>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !name.trim()) return;
              void act(async () => {
                const saved = await invoke("save_tag_group", {
                  group: {
                    id: group?.id ?? "",
                    name,
                    color,
                    description: group?.description ?? "",
                    tags: [],
                  },
                });
                await onSaved(saved);
              });
            }}
          >
            <label>
              グループ名
              <input
                aria-label="グループ名"
                autoFocus
                required
                maxLength={256}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <span className="tag-group-color-label">色</span>
            <div className="tag-group-colors" role="radiogroup" aria-label="色">
              <button
                type="button"
                role="radio"
                aria-checked={color === null}
                aria-label="色なし"
                className="no-color"
                onClick={() => setColor(null)}
              />
              {groupColors.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  role="radio"
                  aria-checked={color === hex}
                  aria-label={hex}
                  style={{ background: hex }}
                  onClick={() => setColor(hex)}
                />
              ))}
            </div>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              {group && (
                <button
                  type="button"
                  className="tag-group-delete"
                  disabled={busy}
                  onClick={() =>
                    confirmDelete
                      ? void act(async () => {
                          await invoke("delete_tag_group", { id: group.id });
                          await onDeleted();
                        })
                      : setConfirmDelete(true)
                  }
                >
                  {confirmDelete ? "本当に削除する" : "グループを削除"}
                </button>
              )}
              <span className="toolbar-spacer" />
              <button type="submit" disabled={busy || !name.trim()}>
                {busy ? "保存中…" : group ? "保存" : "作成"}
              </button>
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Renames a tag; naming it after an existing tag merges the two. */
function RenameDialog({
  from,
  existing,
  onClose,
  onRename,
}: {
  from: string;
  existing: Set<string>;
  onClose: () => void;
  onRename: (to: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(from);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const to = draft.trim();
  const merge = to !== from && existing.has(to);
  const problem = !to
    ? "タグ名を入力してください"
    : to.includes(",")
      ? "タグ名にカンマは使えません"
      : "";
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog tag-rename-dialog">
          <Dialog.Title>タグ名を変更</Dialog.Title>
          <Dialog.Description>
            「{from}
            」が付いたすべてのファイルと、このタグを使うスマートフォルダが新しい名前に変わります。
          </Dialog.Description>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (problem || busy) return;
              if (to === from) return onClose();
              setBusy(true);
              setError("");
              try {
                await onRename(to);
                onClose();
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              新しい名前
              <input
                aria-label="新しいタグ名"
                autoFocus
                value={draft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            {merge && (
              <p className="tag-merge-note">
                「{to}」はすでにあります。保存すると「{from}」は「{to}
                」に統合され、なくなります。
              </p>
            )}
            {(problem || error) && (
              <p role="alert" className="error">
                {error || problem}
              </p>
            )}
            <div className="dialog-actions">
              <button type="submit" disabled={busy || !!problem}>
                {busy ? "処理中…" : merge ? "統合する" : "保存"}
              </button>
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
