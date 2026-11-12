import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { invoke } from "./ipc";
import { useQueryClient } from "@tanstack/react-query";
import type { Selection } from "./generated/Selection";
import type { MetadataPatch } from "./generated/MetadataPatch";
export function BulkEdit({
  selection,
  count,
  onError,
  initialOpen,
}: {
  selection: Selection;
  count: number;
  onError: (message: string) => void;
  initialOpen?: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(initialOpen ?? false);
  const [busy, setBusy] = useState(false);
  const [apply, setApply] = useState({
    name: false,
    tags: false,
    rating: false,
    note: false,
  });
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");
  const [tagMode, setTagMode] = useState<"add" | "remove" | "replace">("add");
  const [rating, setRating] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function save() {
    const patch: MetadataPatch = {
      name: apply.name ? name : null,
      tags: apply.tags
        ? {
            kind: tagMode,
            values: tags
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : null,
      rating: apply.rating ? rating : null,
      note: apply.note ? note : null,
    };
    setBusy(true);
    setError("");
    try {
      const n = await invoke("update_selection", { selection, patch });
      await qc.invalidateQueries();
      setMessage(`${n.toLocaleString()} 件に適用しました`);
      setOpen(false);
    } catch (e) {
      setError(String(e));
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const disabled =
    busy ||
    !Object.values(apply).some(Boolean) ||
    (apply.name && !name.trim()) ||
    (apply.tags && tagMode !== "replace" && !tags.trim());
  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            setOpen(value);
            setError("");
          }
        }}
      >
        <Dialog.Trigger asChild>
          <button disabled={!count}>一括編集</button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="modal-overlay" />
          <Dialog.Content className="operation-dialog">
            <Dialog.Title>{count.toLocaleString()} 件を一括編集</Dialog.Title>
            <Dialog.Description>
              チェックした項目だけを変更します。元ファイルの名前・内容・場所は変更しません。
            </Dialog.Description>
            {selection.kind === "query" && (
              <p>検索条件と選択範囲に一致する対象へ適用します。</p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              className="bulk-form"
            >
              <label className="bulk-toggle">
                <input
                  type="checkbox"
                  checked={apply.name}
                  onChange={(e) =>
                    setApply({ ...apply, name: e.target.checked })
                  }
                />
                表示名を統一
              </label>
              {apply.name && (
                <input
                  aria-label="一括表示名"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              )}
              <label className="bulk-toggle">
                <input
                  type="checkbox"
                  checked={apply.tags}
                  onChange={(e) =>
                    setApply({ ...apply, tags: e.target.checked })
                  }
                />
                タグを変更
              </label>
              {apply.tags && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="タグの変更方法"
                    value={tagMode}
                    onChange={(e) =>
                      setTagMode(e.target.value as typeof tagMode)
                    }
                  >
                    <option value="add">追加</option>
                    <option value="remove">削除</option>
                    <option value="replace">すべて置換</option>
                  </select>
                  <input
                    className="flex-1"
                    aria-label="一括タグ"
                    placeholder="タグをカンマで区切る"
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                  />
                </div>
              )}
              <label className="bulk-toggle">
                <input
                  type="checkbox"
                  checked={apply.rating}
                  onChange={(e) =>
                    setApply({ ...apply, rating: e.target.checked })
                  }
                />
                評価を変更
              </label>
              {apply.rating && (
                <select
                  aria-label="一括評価"
                  value={rating}
                  onChange={(e) => setRating(Number(e.target.value))}
                >
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n ? "★".repeat(n) : "未評価"}
                    </option>
                  ))}
                </select>
              )}
              <label className="bulk-toggle">
                <input
                  type="checkbox"
                  checked={apply.note}
                  onChange={(e) =>
                    setApply({ ...apply, note: e.target.checked })
                  }
                />
                メモをすべて置き換える
              </label>
              {apply.note && (
                <>
                  <textarea
                    aria-label="一括メモ"
                    rows={5}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                  {!note && (
                    <p>空欄で適用すると、選択した画像のメモを消去します。</p>
                  )}
                </>
              )}
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <div className="flex items-center gap-2 mt-5">
                <button type="submit" disabled={disabled}>
                  {busy ? "適用しています…" : "選択した画像へ適用"}
                </button>
                <Dialog.Close asChild>
                  <button type="button" disabled={busy}>
                    戻る
                  </button>
                </Dialog.Close>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {message && (
        <span role="status" className="text-xs">
          {message}
        </span>
      )}
    </>
  );
}
