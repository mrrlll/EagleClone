import { memo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { HoverAnimation } from "./HoverAnimation";
import { invoke } from "../ipc";
import { useSettings } from "../settings/settingsStore";
import { DraggableTile } from "../Dragging";
import type { Asset } from "../generated/Asset";
import { recordRender } from "../measurement";
import type { ViewMode } from "./masonry";
import "./grid.css";

/** Everyday formats are not labelled, so the badge marks only the unusual ones. */
const unlabelled = new Set(["JPG", "JPEG", "PNG"]);

interface Props {
  asset: Asset;
  index: number;
  column: number;
  selected: boolean;
  disabled: boolean;
  view: ViewMode;
  size: number;
  imageHeight?: number;
  total: number;
  onSelect: (
    asset: Asset,
    index: number,
    modifiers?: { toggle?: boolean; range?: boolean },
  ) => void;
  onPreview: (asset: Asset) => void;
  onThumbnailError: (id: string) => void;
  onContextMenu?: (
    event: React.MouseEvent,
    asset: Asset,
    index: number,
  ) => void;
}

export const AssetTile = memo(function AssetTile({
  asset,
  index,
  column,
  selected,
  disabled,
  view,
  size,
  imageHeight,
  total,
  onSelect,
  onPreview,
  onThumbnailError,
  onContextMenu,
}: Props) {
  recordRender("tile");
  const [hoverSession, setHoverSession] = useState<string | null>(null);
  const format = asset.path
    .split(/[\\/]/)
    .at(-1)
    ?.match(/\.([^.]+)$/)?.[1]
    .toUpperCase();
  return (
    <DraggableTile
      asset={asset}
      index={index}
      disabled={disabled}
      className={`tile ${view === "list" ? `asset-list ${index % 2 ? "list-stripe" : ""} ` : view === "masonry" ? "aspect-tile " : ""}${selected ? "selected" : ""}`}
      role={view === "masonry" ? "option" : "gridcell"}
      aria-selected={selected}
      aria-colindex={view === "masonry" ? undefined : column + 1}
      aria-posinset={view === "masonry" ? index + 1 : undefined}
      aria-setsize={view === "masonry" ? total : undefined}
      data-asset-id={asset.id}
      onClick={(event) =>
        onSelect(asset, index, {
          toggle: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        })
      }
      onDoubleClick={() => {
        // 環境設定 → コントロール → ダブルクリック.
        if (useSettings.getState().saved.controls.doubleClick === "default_app")
          void invoke("open_asset", { id: asset.id, reveal: false }).catch(() =>
            onPreview(asset),
          );
        else onPreview(asset);
      }}
      onContextMenu={(event) => onContextMenu?.(event, asset, index)}
    >
      <div
        className="picture"
        onMouseEnter={() => {
          if (
            useSettings.getState().saved.controls.hoverAnimation &&
            /\.(gif|png|apng)$/i.test(asset.path)
          )
            setHoverSession(`${Date.now()}-${performance.now()}`);
        }}
        onMouseLeave={() => setHoverSession(null)}
        style={{
          height:
            view === "list"
              ? Math.round((size * 32) / 170)
              : (imageHeight ?? size),
        }}
      >
        {format && !unlabelled.has(format) && (
          <span className="format-label" aria-label={`ファイル形式 ${format}`}>
            {format}
          </span>
        )}
        {asset.thumbnail ? (
          <img
            className="thumbnail-still"
            loading="lazy"
            draggable={false}
            src={convertFileSrc(asset.thumbnail)}
            alt=""
            onError={() => onThumbnailError(asset.id)}
          />
        ) : (
          <span>▧</span>
        )}
        {hoverSession && (
          <HoverAnimation asset={asset} session={hoverSession} />
        )}
      </div>
      <span className="asset-title">
        {asset.kind === "video" && (
          <small className="video-kind">
            ▶ 動画
            {asset.duration_ms != null
              ? ` ${Math.floor(asset.duration_ms / 60000)}:${String(Math.floor(asset.duration_ms / 1000) % 60).padStart(2, "0")}`
              : ""}
          </small>
        )}
        {asset.annotation_match && (
          <small className="annotation-match">注釈で一致</small>
        )}
        <span className="filename">{asset.name}</span>
      </span>
      <small className="asset-dimensions">
        {asset.missing
          ? "リンク切れ"
          : asset.kind === "font"
            ? "フォント"
            : asset.kind === "document"
              ? "ドキュメント"
              : asset.kind === "sheet"
                ? "シート"
                : asset.kind === "audio"
                  ? `♫ ${asset.duration_ms == null ? "音声" : `${Math.floor(asset.duration_ms / 60000)}:${String(Math.floor(asset.duration_ms / 1000) % 60).padStart(2, "0")}`}`
                  : `${asset.width} × ${asset.height}`}
      </small>
      {view === "list" && (
        <>
          <span className="list-extension">{format?.toLowerCase() || "—"}</span>
          <span className="list-size">
            {asset.size >= 1048576
              ? (asset.size / 1048576).toFixed(1) + " MB"
              : (asset.size / 1024).toFixed(1) + " KB"}
          </span>
          <time className="list-added">
            {asset.indexed_ms
              ? new Intl.DateTimeFormat("ja-JP", {
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                }).format(new Date(asset.indexed_ms))
              : "—"}
          </time>
        </>
      )}
    </DraggableTile>
  );
});
