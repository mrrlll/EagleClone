import { copyText } from "../clipboard";
import { extension as getExtension, fileName, plainPath } from "../paths";
import { matchExcerpt } from "../explorer/assetMatches";
import { createMetadataSaver, edits, same, type Edits } from "./metadataSave";
import {
  formatDateTime,
  formatDuration,
  formatFileSize,
  formatRelativeDate,
} from "../format";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { TagField } from "../tags/TagPicker";
import type { Asset } from "../generated/Asset";
import { invoke } from "../ipc";
import { renameAsset } from "../rename/renameStore";
import { FormatDetails } from "./FormatDetails";
import { InspectorSection } from "./InspectorSection";

function dimensions(width: number, height: number) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return `${width} × ${height} px ・ ${width / a}:${height / a}`;
}

/**
 * Name, note, tags and rating for one file. Changes are saved on their own
 * shortly after the user stops editing, and when the selection moves on.
 */
export function MetadataEditor({
  asset,
  search,
  onSave,
  onPreview,
  onOpenFolder,
  onError,
  warning,
  folders,
  palette,
  pluginRows,
}: {
  asset: Asset;
  search: string;
  onSave: (asset: Asset) => Promise<void>;
  onPreview: () => void;
  onOpenFolder: (path: string) => void;
  onError: (message: string) => void;
  warning?: ReactNode;
  folders: ReactNode;
  palette: ReactNode;
  pluginRows: ReactNode;
}) {
  const [draft, setDraft] = useState(() => edits(asset));
  const saved = useRef(edits(asset));
  const latest = useRef({ asset, draft, onSave });
  latest.current = { asset, draft, onSave };
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  // Adopt changes made elsewhere (bulk edit, drag onto a tag) unless the user is mid-edit.
  useEffect(() => {
    const incoming = edits(asset);
    setDraft((current) => (same(current, saved.current) ? incoming : current));
    saved.current = incoming;
  }, [asset]);
  const [saveMetadata] = useState(() =>
    createMetadataSaver(saved, (saving) => {
      if (mounted.current) setSaving(saving);
    }),
  );
  function save(next: Edits) {
    const current = latest.current;
    void saveMetadata(current.asset, next, current.onSave);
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
  const filename = fileName(asset.path);
  const extension = getExtension(filename)?.toUpperCase() ?? "—";
  const displayPath = plainPath(asset.path);
  const pathParts = displayPath.split("\\");
  const [noteFocused, setNoteFocused] = useState(false);
  const run = (action: Promise<unknown>) =>
    void action.catch((error) => onError(String(error)));
  return (
    <div className="metadata-editor">
      {warning}
      {asset.kind === "html" && <Icon name="html" />}
      {asset.kind !== "html" && asset.thumbnail && (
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
      <label className="inspector-name">
        <span>表示名</span>
        <input
          className="inspector-field"
          aria-label="表示名"
          placeholder="名前"
          value={draft.name}
          onChange={(e) => change({ name: e.target.value })}
          onBlur={() => void save(draft)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </label>
      {draft.name !== filename && (
        <div className="inspector-filename">
          <span>ファイル名 {filename}</span>
          <button
            type="button"
            aria-label="ファイル名を変更"
            title="ファイル名を変更 (F2)"
            disabled={asset.missing}
            onClick={() => renameAsset(asset)}
          >
            <Icon name="edit" />
          </button>
        </div>
      )}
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
      <InspectorSection id="tags" title="タグ">
        <TagField
          values={draft.tags ? draft.tags.split(",") : []}
          onChange={(values) => change({ tags: values.join(",") })}
        />
      </InspectorSection>
      {folders}
      <InspectorSection id="note" title="メモ" className="inspector-note">
        <textarea
          className="inspector-field"
          aria-label="メモ"
          placeholder="メモ…"
          rows={2}
          value={draft.note}
          onChange={(e) => change({ note: e.target.value })}
          onFocus={() => setNoteFocused(true)}
          onBlur={() => {
            setNoteFocused(false);
            save(draft);
          }}
        />
        {!noteFocused && /https?:\/\//i.test(draft.note) && (
          <div className="inspector-note-links">
            {Array.from(
              new Set(draft.note.match(/https?:\/\/[^\s<>"「」]+/gi)),
            ).map((url) => (
              <a
                key={url}
                href={url}
                onClick={(event) => {
                  event.preventDefault();
                  run(invoke("open_link", { url }));
                }}
              >
                {url}
              </a>
            ))}
          </div>
        )}
      </InspectorSection>
      {search &&
        (
          [
            ["名前", draft.name],
            ["ファイル名", filename === draft.name ? "" : filename],
            ["タグ", draft.tags],
            ["メモ", draft.note],
          ] as const
        ).map(([label, value]) => {
          const hit = matchExcerpt(value, search);
          return (
            hit && (
              <p className="inspector-match" key={label}>
                <small>{label}</small>{" "}
                {hit.map(({ text, match }, index) =>
                  match ? <mark key={index}>{text}</mark> : text,
                )}
              </p>
            )
          );
        })}
      {saving && <p role="status">保存中…</p>}
      {palette}
      <InspectorSection id="info" title="インフォメーション">
        <dl className="inspector-info">
          {extension !== "PDF" &&
            (asset.kind === "image" || asset.kind === "video") &&
            asset.width > 0 &&
            asset.height > 0 && (
              <>
                <dt>寸法</dt>
                <dd
                  title={`${((asset.width * asset.height) / 1_000_000).toLocaleString("ja-JP", { maximumFractionDigits: 2 })} MP`}
                >
                  {dimensions(asset.width, asset.height)}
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
          <dd title={`${asset.size.toLocaleString("ja-JP")} バイト`}>
            {formatFileSize(asset.size)}
          </dd>
          <dt>形式</dt>
          <dd>{extension}</dd>
          {(
            [
              ["追加日", asset.indexed_ms],
              ["更新日", asset.modified_ms],
              ["最近使用", asset.used_ms],
            ] as const
          ).map(([label, timestamp]) =>
            timestamp != null && timestamp > 0 ? (
              <div className="inspector-info-row" key={label}>
                <dt>{label}</dt>
                <dd title={formatDateTime(timestamp, "full")}>
                  {formatRelativeDate(timestamp)}
                </dd>
              </div>
            ) : null,
          )}
          {pluginRows}
        </dl>
        <nav
          className="inspector-path"
          aria-label="ファイルの場所"
          title={displayPath}
        >
          {pathParts.map((part, index) => {
            if (!part) return index < 2 ? "\\" : null;
            if (index === pathParts.length - 1) return part;
            let path = pathParts.slice(0, index + 1).join("\\");
            if (asset.path.startsWith("\\\\?\\UNC\\"))
              path = "\\\\?\\UNC\\" + path.slice(2);
            else if (asset.path.startsWith("\\\\?\\")) path = "\\\\?\\" + path;
            if (/^[A-Z]:$/i.test(part)) path += "\\";
            return (
              <span key={path}>
                {index < 3 && displayPath.startsWith("\\\\") ? (
                  part
                ) : (
                  <button type="button" onClick={() => onOpenFolder(path)}>
                    {part}
                  </button>
                )}
                {"\\"}
              </span>
            );
          })}
        </nav>
        <div className="inspector-file-actions">
          <button
            type="button"
            aria-label="エクスプローラーで表示"
            title="エクスプローラーで表示"
            disabled={asset.missing}
            onClick={() =>
              run(invoke("open_asset", { id: asset.id, reveal: true }))
            }
          >
            <Icon name="folder" />
          </button>
          <button
            type="button"
            aria-label="パスをコピー"
            title="パスをコピー"
            onClick={() => run(copyText(displayPath))}
          >
            <Icon name="copy" />
          </button>
          <button
            type="button"
            aria-label="既定のアプリで開く"
            title="既定のアプリで開く"
            disabled={asset.missing}
            onClick={() =>
              run(invoke("open_asset", { id: asset.id, reveal: false }))
            }
          >
            <Icon name="eye" />
          </button>
        </div>
      </InspectorSection>
      <FormatDetails asset={asset} extension={extension} />
    </div>
  );
}
