import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import { TokenInput } from "../smart/TokenInput";
import type { Asset } from "../generated/Asset";

function clock(milliseconds: number) {
  return `${Math.floor(milliseconds / 60000)}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}`;
}
function fileSize(bytes: number) {
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(2)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}
const dateTime = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: false,
});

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
  onSave,
  onPreview,
}: {
  asset: Asset;
  onSave: (asset: Asset) => Promise<boolean>;
  onPreview: () => void;
}) {
  const [draft, setDraft] = useState(() => edits(asset));
  const saved = useRef(edits(asset));
  const latest = useRef({ asset, draft, onSave });
  latest.current = { asset, draft, onSave };
  const [failed, setFailed] = useState(false);
  // Adopt changes made elsewhere (bulk edit, drag onto a tag) unless the user is mid-edit.
  useEffect(() => {
    const incoming = edits(asset);
    setDraft((current) => (same(current, saved.current) ? incoming : current));
    saved.current = incoming;
  }, [asset]);
  async function save(next: Edits) {
    const current = latest.current;
    if (same(next, saved.current) || !next.name.trim()) return;
    const previous = saved.current;
    saved.current = next;
    const ok = await current.onSave({ ...current.asset, ...next });
    if (!ok) saved.current = previous;
    setFailed(!ok);
  }
  useEffect(() => {
    const timer = setTimeout(() => void save(draft), 600);
    return () => clearTimeout(timer);
  }, [draft]);
  // Leaving this file (another selection, closing) must not lose the last keystrokes.
  useEffect(() => () => void save(latest.current.draft), []);
  const change = (patch: Partial<Edits>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const tags = useQuery({
    queryKey: ["tags"],
    queryFn: () => invoke("list_tags"),
  });
  const tagNames = useMemo(
    () => (tags.data ?? []).map((tag) => tag.name),
    [tags.data],
  );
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
      {failed && (
        <p role="alert" className="inspector-error">
          保存できませんでした。入力内容は残っています。
        </p>
      )}
      <section className="inspector-section">
        <h3>タグ</h3>
        <TokenInput
          label="タグ"
          placeholder="タグをカンマで区切る"
          values={draft.tags ? draft.tags.split(",") : []}
          suggestions={tagNames}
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
              <dd>{clock(asset.duration_ms)}</dd>
            </>
          )}
          <dt>ファイルサイズ</dt>
          <dd>{fileSize(asset.size)}</dd>
          <dt>形式</dt>
          <dd>{extension}</dd>
          {asset.indexed_ms > 0 && (
            <>
              <dt>追加日</dt>
              <dd>{dateTime.format(new Date(asset.indexed_ms))}</dd>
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
