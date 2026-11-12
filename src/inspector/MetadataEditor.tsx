import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../Icon";
import type { Asset } from "../generated/Asset";

function clock(milliseconds: number) {
  return `${Math.floor(milliseconds / 60000)}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}`;
}

/** Name, rating, tags and note for one file. Edits are kept until the user saves. */
export function MetadataEditor({
  asset,
  onSave,
  onPreview,
}: {
  asset: Asset;
  onSave: (a: Asset) => Promise<boolean>;
  onPreview: () => void;
}) {
  const [a, setA] = useState(asset);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setA(asset);
  }, [asset]);
  return (
    <form
      onChange={() => {
        dirty.current = true;
        setSaved(false);
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving) return;
        setSaving(true);
        try {
          const ok = await onSave(a);
          if (ok) dirty.current = false;
          setSaved(ok);
        } finally {
          setSaving(false);
        }
      }}
    >
      <fieldset disabled={saving} className="metadata-fields">
        {asset.thumbnail && (
          <button type="button" className="preview-trigger" onClick={onPreview}>
            <img
              className="preview"
              src={convertFileSrc(asset.thumbnail)}
              alt={a.name}
            />
            <span>
              {asset.kind === "audio"
                ? "音声を再生"
                : asset.kind === "font"
                  ? "書体をプレビュー"
                  : "拡大して見る"}
            </span>
          </button>
        )}
        <label>
          表示名
          <input
            value={a.name}
            onChange={(e) => {
              setSaved(false);
              setA({ ...a, name: e.target.value });
            }}
          />
        </label>
        <div className="rating-field" role="group" aria-label="評価">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              aria-label={`評価 ${n}`}
              aria-pressed={a.rating >= n}
              title={`${n}つ星（もう一度押すと解除）`}
              onClick={() => {
                dirty.current = true;
                setSaved(false);
                setA({ ...a, rating: a.rating === n ? 0 : n });
              }}
            >
              <Icon name="star" />
            </button>
          ))}
          <small>{a.rating ? `${a.rating} / 5` : "未評価"}</small>
        </div>
        <label>
          タグ
          <input
            placeholder="タグをカンマで区切る"
            value={a.tags}
            onChange={(e) => setA({ ...a, tags: e.target.value })}
          />
        </label>
        <label>
          メモ
          <textarea
            rows={4}
            value={a.note}
            onChange={(e) => setA({ ...a, note: e.target.value })}
          />
        </label>
        <button type="submit">
          {saving ? "保存中…" : saved ? "保存しました" : "変更を保存"}
        </button>
      </fieldset>
      <dl>
        <dt>
          {asset.kind === "audio"
            ? "長さ"
            : asset.kind === "font"
              ? "形式"
              : "サイズ"}
        </dt>
        <dd>
          {asset.kind === "font"
            ? asset.path.split(".").at(-1)?.toUpperCase()
            : asset.kind === "audio"
              ? asset.duration_ms == null
                ? "—"
                : clock(asset.duration_ms)
              : `${a.width} × ${a.height}`}
        </dd>
        <dt>容量</dt>
        <dd>{(a.size / 1024).toFixed(1)} KB</dd>
        <dt>元ファイル</dt>
        <dd className="path">{asset.path}</dd>
      </dl>
    </form>
  );
}
