import { matchExcerpt } from "../assetMatches";
import { notifyError, notifySuccess } from "../app/useNotifications";
import { formatDateTime, formatDuration, formatFileSize } from "../format";
import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../Icon";
import { TagField } from "../tags/TagPicker";
import type { Asset } from "../generated/Asset";

type Edits = Pick<Asset, "name" | "tags" | "note" | "rating">;
const edits = ({ name, tags, note, rating }: Asset): Edits => ({
  name,
  tags,
  note,
  rating,
});
const same = (a: Edits, b: Edits) =>
  a.name === b.name &&
  a.tags === b.tags &&
  a.note === b.note &&
  a.rating === b.rating;

/**
 * Name, note, tags and rating for one file. Changes are saved on their own
 * shortly after the user stops editing, and when the selection moves on.
 */
export function MetadataEditor({
  asset,
  search,
  onSave,
  onPreview,
}: {
  asset: Asset;
  search: string;
  onSave: (asset: Asset) => Promise<void>;
  onPreview: () => void;
}) {
  const [draft, setDraft] = useState(() => edits(asset));
  const saved = useRef(edits(asset));
  const latest = useRef({ asset, draft, onSave });
  latest.current = { asset, draft, onSave };
  const [saving, setSaving] = useState(false);
  const queue = useRef(Promise.resolve());
  const mounted = useRef(true);
  // Adopt changes made elsewhere (bulk edit, drag onto a tag) unless the user is mid-edit.
  useEffect(() => {
    const incoming = edits(asset);
    setDraft((current) => (same(current, saved.current) ? incoming : current));
    saved.current = incoming;
  }, [asset]);
  function save(next: Edits) {
    const current = latest.current;
    if (!next.name.trim()) return;
    queue.current = queue.current.then(async () => {
      if (same(next, saved.current)) return;
      if (mounted.current) setSaving(true);
      try {
        await current.onSave({ ...current.asset, ...next });
        saved.current = next;
        notifySuccess("保存しました");
      } catch (error) {
        notifyError(String(error), "ファイル情報を保存できませんでした");
      } finally {
        if (mounted.current) setSaving(false);
      }
    });
  }
  useEffect(() => {
    const timer = setTimeout(() => save(draft), 600);
    return () => clearTimeout(timer);
  }, [draft]);
  // Leaving this file must preserve edits typed while a previous save was running.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      save(latest.current.draft);
    };
  }, []);
  const change = (patch: Partial<Edits>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const extension = asset.path.split(".").at(-1)?.toUpperCase() ?? "—";
  return (
    <div className="metadata-editor">
      {asset.thumbnail && (
        <button
          type="button"
          className="inspector-preview"
          title={
            asset.kind === "audio"
              ? "音声を再生"
              : asset.kind === "font"
                ? "書体をプレビュー"
                : asset.kind === "document" || asset.kind === "sheet"
                  ? "開いて編集"
                  : "拡大して見る"
          }
          onClick={onPreview}
        >
          <img src={convertFileSrc(asset.thumbnail)} alt={draft.name} />
        </button>
      )}
      <input
        className="inspector-field"
        aria-label="表示名"
        placeholder="名前"
        value={draft.name}
        onChange={(e) => change({ name: e.target.value })}
        onBlur={() => void save(draft)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <textarea
        className="inspector-field"
        aria-label="メモ"
        placeholder="メモ…"
        rows={2}
        value={draft.note}
        onChange={(e) => change({ note: e.target.value })}
        onBlur={() => void save(draft)}
      />
      {search &&
        (
          [
            ["名前", draft.name],
            ["タグ", draft.tags],
            ["メモ", draft.note],
          ] as const
        ).map(([label, value]) => {
          const hit = matchExcerpt(value, search);
          return (
            hit && (
              <p className="inspector-match" key={label}>
                <small>{label}</small> {hit[0]}
                <mark>{hit[1]}</mark>
                {hit[2]}
              </p>
            )
          );
        })}
      {saving && <p role="status">保存中…</p>}
      <section className="inspector-section">
        <h3>タグ</h3>
        <TagField
          values={draft.tags ? draft.tags.split(",") : []}
          onChange={(values) => change({ tags: values.join(",") })}
        />
      </section>
      <section className="inspector-section">
        <h3>インフォメーション</h3>
        <dl className="inspector-info">
          <dt>評価</dt>
          <dd>
            <span className="rating-field" role="group" aria-label="評価">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-label={`評価 ${n}`}
                  aria-pressed={draft.rating >= n}
                  title={`${n}つ星（もう一度押すと解除）`}
                  onClick={() => change({ rating: draft.rating === n ? 0 : n })}
                >
                  <Icon name="star" />
                </button>
              ))}
            </span>
          </dd>
          {asset.kind !== "font" &&
            asset.kind !== "audio" &&
            asset.kind !== "document" &&
            asset.kind !== "sheet" && (
              <>
                <dt>寸法</dt>
                <dd>
                  {asset.width} × {asset.height}
                </dd>
              </>
            )}
          {asset.duration_ms != null && (
            <>
              <dt>長さ</dt>
              <dd>{formatDuration(asset.duration_ms)}</dd>
            </>
          )}
          <dt>ファイルサイズ</dt>
          <dd>{formatFileSize(asset.size)}</dd>
          <dt>形式</dt>
          <dd>{extension}</dd>
          {asset.indexed_ms > 0 && (
            <>
              <dt>追加日</dt>
              <dd>{formatDateTime(asset.indexed_ms)}</dd>
            </>
          )}
        </dl>
        <p className="inspector-path" title={asset.path}>
          {asset.path.replace(/^\\\\\?\\(UNC\\)?/, "")}
        </p>
      </section>
    </div>
  );
}
