import { extension, fileName, plainPath } from "../paths";
import { Icon } from "../ui/Icon";
import { notifyError } from "../app/useNotifications";
import { matchingFields } from "../explorer/assetMatches";
import type { JobInfo } from "../generated/JobInfo";
import { formatDateTime, formatDuration, formatFileSize } from "../format";
import { memo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { HoverAnimation } from "./HoverAnimation";
import { invoke } from "../ipc";
import { useSettings } from "../settings/settingsStore";
import { DraggableTile } from "../explorer/Dragging";
import type { Asset } from "../generated/Asset";
import { recordRender } from "../measurement";
import type { ViewMode } from "./masonry";
import type { ExplorerPaneId } from "../explorer/explorerStore";
import { useCutPath } from "../explorer/useFileClipboard";
import { useAudio } from "../audio/audioStore";
import { kindLabel, type ListColumn } from "./listColumns";
import "./grid.css";

/** Everyday formats are not labelled, so the badge marks only the unusual ones. */
const unlabelled = new Set(["JPG", "JPEG", "PNG"]);

interface Props {
  asset: Asset;
  paneId: ExplorerPaneId;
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
  onOpenInReaderTab?: (asset: Asset) => void;
  thumbnailFailed?: boolean;
  jobs?: Pick<JobInfo, "id" | "state">[];
  search?: string;
  onRetryThumbnail: (id: string) => Promise<string>;
  /** The list view's columns after the name. */
  listColumns?: readonly ListColumn[];
  onContextMenu?: (
    event: React.MouseEvent,
    asset: Asset,
    index: number,
  ) => void;
}

export const AssetTile = memo(function AssetTile({
  asset,
  paneId,
  index,
  column,
  selected,
  disabled,
  view,
  size,
  listColumns = [],
  imageHeight,
  total,
  onSelect,
  onPreview,
  onOpenInReaderTab,
  thumbnailFailed,
  jobs,
  search = "",
  onRetryThumbnail,
  onContextMenu,
}: Props) {
  recordRender("tile");
  const [hoverSession, setHoverSession] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [retryJob, setRetryJob] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pendingRetry =
    submitting ||
    !!(
      retryJob &&
      jobs?.some(
        (job) =>
          job.id === retryJob &&
          !["completed", "failed", "cancelled"].includes(job.state),
      )
    );
  const thumbnail = asset.thumbnail
    ? convertFileSrc(asset.thumbnail) + (retry ? "?retry=" + retry : "")
    : null;
  const failed =
    !asset.missing &&
    !pendingRetry &&
    (thumbnail ? broken === thumbnail : thumbnailFailed);
  const matches = matchingFields(asset, search);
  const matchLabels = [
    ...matches.map((label) => `${label}で一致`),
    ...(asset.annotation_match ? ["注釈で一致"] : []),
  ];

  async function retryThumbnail() {
    if (thumbnail) {
      setRetry((version) => version + 1);
      return;
    }
    setSubmitting(true);
    try {
      setRetryJob(await onRetryThumbnail(asset.id));
    } catch (error) {
      notifyError(String(error), "サムネイルを再試行できませんでした");
    } finally {
      setSubmitting(false);
    }
  }
  const cut = useCutPath(asset.path);
  const sounding = useAudio((state) =>
    state.current?.id === asset.id
      ? state.current.playing
        ? "playing"
        : "paused"
      : null,
  );
  const format = extension(fileName(asset.path))?.toUpperCase();
  const unregistered = asset.id.startsWith("recent-");
  return (
    <>
      <DraggableTile
        asset={asset}
        paneId={paneId}
        index={index}
        disabled={disabled || unregistered}
        className={`tile ${view === "list" ? `asset-list ${index % 2 ? "list-stripe" : ""} ` : view === "masonry" ? "aspect-tile " : ""}${selected ? "selected" : ""}`}
        role={view === "masonry" ? "option" : "gridcell"}
        aria-selected={selected}
        aria-colindex={view === "masonry" ? undefined : column + 1}
        aria-posinset={view === "masonry" ? index + 1 : undefined}
        aria-setsize={view === "masonry" ? total : undefined}
        data-asset-id={asset.id}
        data-cut={cut || undefined}
        data-missing={asset.missing || undefined}
        data-audio={sounding ?? undefined}
        onClick={(event) =>
          onSelect(asset, index, {
            toggle: event.ctrlKey || event.metaKey,
            range: event.shiftKey,
          })
        }
        onDoubleClick={() => {
          // 環境設定 → コントロール → ダブルクリック.
          if (
            !unregistered && useSettings.getState().saved.controls.doubleClick === "default_app"
          )
            void invoke("open_asset", { id: asset.id, reveal: false }).catch(
              () => onPreview(asset),
            );
          else onPreview(asset);
        }}
        onMouseDown={(event) => {
          if (event.button === 1 && onOpenInReaderTab) event.preventDefault();
        }}
        onAuxClick={(event) => {
          if (event.button !== 1 || !onOpenInReaderTab || asset.missing || disabled) return;
          event.preventDefault();
          onOpenInReaderTab(asset);
        }}
        onKeyDown={(event) => {
          if (unregistered && event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            onPreview(asset);
          }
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
            <span
              className="format-label"
              aria-label={`ファイル形式 ${format}`}
            >
              {format}
            </span>
          )}
          {thumbnail && !failed && !asset.missing ? (
            <img
              className="thumbnail-still"
              loading="lazy"
              draggable={false}
              src={thumbnail}
              alt=""
              onError={() => setBroken(thumbnail)}
            />
          ) : (
            <span
              className="thumbnail-state"
              data-state={
                asset.missing ? "missing" : failed ? "failed" : "pending"
              }
              aria-label={
                asset.missing
                  ? "元ファイルが見つかりません"
                  : unregistered
                    ? "未登録ファイル"
                    : failed
                    ? "サムネイル生成に失敗"
                    : "サムネイル生成待ち"
              }
            >
              {asset.missing ? <Icon name="missing" /> : failed ? "!" : "▧"}
            </span>
          )}
          {hoverSession && (
            <HoverAnimation asset={asset} session={hoverSession} />
          )}
          {view !== "list" &&
            (matchLabels.length > 0 || asset.kind === "video") && (
              <div className="thumbnail-badges">
                {matchLabels.length > 0 && (
                  <small
                    className="thumbnail-match"
                    title={matchLabels.join("・")}
                  >
                    {matchLabels.join("・")}
                  </small>
                )}
                {asset.kind === "video" && (
                  <small className="video-kind">
                    ▶{" "}
                    {asset.duration_ms == null
                      ? "動画"
                      : formatDuration(asset.duration_ms)}
                  </small>
                )}
              </div>
            )}
          {sounding && (
            <span
              className="audio-now"
              data-state={sounding}
              role="img"
              aria-label={sounding === "playing" ? "再生中" : "一時停止中"}
            >
              <i />
              <i />
              <i />
            </span>
          )}
        </div>
        <span className="asset-title">
          {view === "list" &&
            matchLabels.map((label) => (
              <small key={label} className="annotation-match">
                {label}
              </small>
            ))}
          <span className="filename">{asset.name}</span>
          {unregistered && <small className="external-status">未登録{asset.missing ? "・リンク切れ" : ""}</small>}
        </span>
        {view === "list" ? (
          listColumns.map((column) => (
            <ListCell
              key={column.key}
              column={column}
              asset={asset}
              format={format}
            />
          ))
        ) : (
          <small className="asset-dimensions">{dimensionsText(asset)}</small>
        )}
      </DraggableTile>
      {failed && !disabled && !unregistered && (
        <button
          className="thumbnail-retry"
          onClick={() => void retryThumbnail()}
          title="サムネイルを再試行"
        >
          再試行
        </button>
      )}
    </>
  );
});

function dimensionsText(asset: Asset) {
  if (asset.missing) return "リンク切れ";
  switch (asset.kind) {
    case "font":
      return "フォント";
    case "document":
      return "ドキュメント";
    case "sheet":
      return "シート";
    case "audio":
      return `♫ ${asset.duration_ms == null ? "音声" : formatDuration(asset.duration_ms)}`;
    default:
      return `${asset.width} × ${asset.height}`;
  }
}

function parentName(path: string) {
  const end = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return end < 0 ? "" : path.slice(0, end);
}

function ListCell({
  column,
  asset,
  format,
}: {
  column: ListColumn;
  asset: Asset;
  format: string | undefined;
}) {
  let text: string;
  let title: string | undefined;
  switch (column.key) {
    case "dimensions":
      text = asset.missing
        ? "リンク切れ"
        : asset.kind === "image" || asset.kind === "video"
          ? `${asset.width} × ${asset.height}`
          : "—";
      break;
    case "duration":
      text =
        asset.duration_ms == null ? "—" : formatDuration(asset.duration_ms);
      break;
    case "kind":
      text = kindLabel(asset.kind);
      break;
    case "extension":
      text = format?.toLowerCase() || "—";
      break;
    case "size":
      text = formatFileSize(asset.size, 1);
      break;
    case "rating":
      text = asset.rating ? "★".repeat(asset.rating) : "—";
      title = asset.rating ? `評価 ${asset.rating}` : undefined;
      break;
    case "tags":
      text = asset.tags.replaceAll(",", "、") || "—";
      title = asset.tags ? text : undefined;
      break;
    case "folder": {
      const folder = parentName(asset.path);
      text = fileName(folder) || folder || "—";
      title = folder ? plainPath(folder) : undefined;
      break;
    }
    case "modified":
      text = asset.modified_ms
        ? formatDateTime(asset.modified_ms, "compact")
        : "—";
      break;
    case "added":
      text = asset.indexed_ms
        ? formatDateTime(asset.indexed_ms, "compact")
        : "—";
      break;
  }
  return (
    <span
      className={`list-cell list-${column.key}${column.key === "dimensions" ? " asset-dimensions" : ""}`}
      data-align={column.align}
      title={title}
    >
      {text}
    </span>
  );
}
