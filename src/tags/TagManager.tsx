import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import type { ConfirmRequest } from "../app/ConfirmDialog";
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

/** "すべてのタグ": every tag with its count, with rename, merge and delete. */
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
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const groups = useMemo(() => {
    const query = text.normalize("NFKC").toLocaleLowerCase();
    const map = new Map<string, { name: string; count: number }[]>();
    for (const tag of tags.data ?? []) {
      if (
        query &&
        !tag.name.normalize("NFKC").toLocaleLowerCase().includes(query)
      )
        continue;
      const key = initial(tag.name);
      map.set(key, [...(map.get(key) ?? []), tag]);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b, "ja"),
    );
  }, [tags.data, text]);
  const names = new Set((tags.data ?? []).map((tag) => tag.name));
  async function refresh() {
    await Promise.all(
      ["tags", "assets", "collections", "singleAsset"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  const total = tags.data?.length ?? 0;
  return (
    <section className="tag-manager" aria-label="すべてのタグ">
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
        <small>{total.toLocaleString()} 個のタグ</small>
      </div>
      {tags.isError && (
        <p role="alert" className="error">
          {String(tags.error)}
        </p>
      )}
      {!tags.isPending && groups.length === 0 && (
        <p className="tag-manager-empty">
          {total
            ? "一致するタグはありません"
            : "まだタグがありません。インスペクターからファイルにタグを付けられます。"}
        </p>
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
      <div className="tag-manager-body">
        {groups.map(([key, items]) => (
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
                    {tag.name}
                    <small>{tag.count.toLocaleString()}</small>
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
    </section>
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
