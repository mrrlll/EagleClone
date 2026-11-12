import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import { Icon } from "./Icon";
import type { Selection } from "./generated/Selection";

export function MultiInspector({
  selection,
  count,
}: {
  selection: Selection;
  count: number;
}) {
  const qc = useQueryClient();
  const samples = useQuery({
    queryKey: ["selectionPreview", selection],
    queryFn: () => invoke("selection_preview", { selection }),
    gcTime: 0,
  });
  const [rating, setRating] = useState<number | null>(null);
  const [tags, setTags] = useState("");
  const [mode, setMode] = useState<"add" | "remove" | "replace">("add");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const changed = await invoke("update_selection", {
        selection,
        patch: {
          name: null,
          note: null,
          rating,
          tags:
            tags.trim() || mode === "replace"
              ? {
                  kind: mode,
                  values: tags
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean),
                }
              : null,
        },
      });
      await Promise.all(
        ["assets", "singleAsset", "tags"].map((key) =>
          qc.invalidateQueries({ queryKey: [key] }),
        ),
      );
      setMessage(`${changed.toLocaleString()} 件に適用しました`);
      setRating(null);
      setTags("");
      setMode("add");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="multi-inspector" aria-label="複数選択の情報">
      <div className="selection-contact-sheet">
        {samples.data?.map((asset) => (
          <div key={asset.id}>
            {asset.thumbnail ? (
              <img src={convertFileSrc(asset.thumbnail)} alt={asset.name} />
            ) : (
              <Icon name="library" />
            )}
          </div>
        ))}
      </div>
      <h2>{count.toLocaleString()} 件を選択中</h2>
      <p>評価・タグの変更は選択中のすべてのファイルに適用します。</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy} className="metadata-fields">
          <span className="multi-field-label">評価をまとめて設定</span>
          <div
            className="rating-field"
            role="group"
            aria-label="選択ファイルの評価"
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                aria-label={`選択ファイルの評価 ${n}`}
                aria-pressed={rating !== null && rating >= n}
                onClick={() => {
                  setRating(n);
                  setMessage("");
                }}
              >
                <Icon name="star" />
              </button>
            ))}
            <button
              type="button"
              className="clear-rating"
              onClick={() => setRating(0)}
            >
              評価を解除
            </button>
          </div>
          <label>
            タグ
            <select
              aria-label="選択ファイルのタグ操作"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="add">すべてに追加</option>
              <option value="remove">すべてから削除</option>
              <option value="replace">すべてのタグを置き換え</option>
            </select>
            <input
              aria-label="選択ファイルのタグ"
              placeholder="タグをカンマで区切る"
              value={tags}
              onChange={(e) => {
                setTags(e.target.value);
                setMessage("");
              }}
            />
          </label>
          {mode === "replace" && (
            <small>
              既存のタグを入力した内容に置き換えます。空欄の場合はすべて解除します。
            </small>
          )}
          <button
            type="submit"
            disabled={
              busy || (rating === null && !tags.trim() && mode !== "replace")
            }
          >
            {busy ? "適用中…" : `${count.toLocaleString()} 件に適用`}
          </button>
        </fieldset>
      </form>
      {message && <p role="status">{message}</p>}
      {(error || samples.error) && (
        <p role="alert">{error || String(samples.error)}</p>
      )}
    </section>
  );
}
