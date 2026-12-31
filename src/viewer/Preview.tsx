import { useReaderLoad } from "./readerLoad";
import { useReaderActivity } from "./readerActivity";
import { isUnregistered } from "../externalAsset";
import { queryKeys } from "../queryKeys";
import { shouldIgnoreKey } from "../keyboard";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "../ipc";
import type { Asset } from "../generated/Asset";
import { ImagePopup } from "./ImagePopup";
import { useSettings } from "../settings/settingsStore";
import type { AnnotationTarget } from "../inspector/InspectorExtras";
import { isVisualMedia } from "../app/readers";

type PreviewProps = {
  asset: Asset;
  onClose: () => void;
  onNavigate: (delta: number) => void;
  canPrevious: boolean;
  canNext: boolean;
  annotationTarget?: AnnotationTarget;
  inline?: boolean;
  compatibleVideo?: boolean;
};

export function Preview(props: PreviewProps) {
  if (!isVisualMedia(props.asset)) return null;
  if (props.asset.kind === "video") return <VideoPreview {...props} />;
  return <ImagePopup {...props} />;
}

function VideoPreview({
  asset,
  onClose,
  onNavigate,
  canPrevious,
  canNext,
  inline = false,
  compatibleVideo = false,
}: PreviewProps) {
  const { active, autoFocus, latest: activity } = useReaderActivity();
  const [loaded, setLoaded] = useState("");
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [useCompatibleCopy, setUseCompatibleCopy] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const { videoAutoplay, loopShortVideos } = useSettings(
    (s) => s.saved.preview,
  );
  const query = useQuery({
    queryKey: queryKeys.preview(asset.id, asset.thumbnail, true, 0),
    queryFn: () =>
      invoke("preview_info", { id: asset.id, animate: true, page: 0 }),
    staleTime: 30000,
    retry: false,
  });
  const info = query.data;
  const url =
    info &&
    `${convertFileSrc(info.asset_id, "media")}?animate=1&page=0&v=${info.version}&r=${retry}&compatible=${useCompatibleCopy ? 1 : 0}`;

  useReaderLoad(!!url && loaded === url, !!query.error || !!error);
  useEffect(() => {
    if (active && autoFocus && inline) stage.current?.focus({ preventScroll: true });
  }, [active, autoFocus, inline]);
  useEffect(() => {
    if (!active) player.current?.pause();
  }, [active]);
  useEffect(() => {
    setError("");
    setDimensions(undefined);
    setUseCompatibleCopy(false);
  }, [asset.id]);

  async function external(reveal = false) {
    try {
      await invoke("open_asset", { id: asset.id, reveal });
    } catch (error) {
      setError(String(error));
    }
  }

  const Surface = inline ? "section" : Dialog.Content;
  const content = (
    <Surface
      className={inline ? "inline-media video-viewer" : "image-dialog"}
      aria-label={inline ? asset.name : undefined}
      onKeyDown={(event) => {
        if (shouldIgnoreKey(event, "defaultPrevented", "isComposing")) return;
        if (inline && event.key === "Escape") {
          event.preventDefault();
          onClose();
          return;
        }
        if (
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          (event.target as HTMLElement).closest(
            "input,textarea,select,video,[contenteditable=true]",
          )
        )
          return;
        if (event.key === "ArrowLeft" && canPrevious) {
          event.preventDefault();
          onNavigate(-1);
        } else if (event.key === "ArrowRight" && canNext) {
          event.preventDefault();
          onNavigate(1);
        } else if (
          event.code === "Space" &&
          !(event.target as HTMLElement).closest("button")
        ) {
          event.preventDefault();
          if (player.current?.paused)
            void player.current
              .play()
              .catch((error) => setError(String(error)));
          else player.current?.pause();
        }
      }}
    >
      <div className="image-toolbar">
        {!inline && <Dialog.Title>{asset.name}</Dialog.Title>}
        <button
          aria-label="前の画像"
          disabled={!canPrevious}
          onClick={() => onNavigate(-1)}
        >
          ←
        </button>
        <button
          aria-label="次の画像"
          disabled={!canNext}
          onClick={() => onNavigate(1)}
        >
          →
        </button>
        {!isUnregistered(asset.id) && <>
          <button onClick={() => void external()}>外部アプリで開く</button>
          <button onClick={() => void external(true)}>保存場所</button>
        </>}
        {!inline && (
          <Dialog.Close asChild>
            <button aria-label="プレビューを閉じる">×</button>
          </Dialog.Close>
        )}
      </div>
      {!inline && (
        <Dialog.Description className="preview-help">
          再生・シーク・音量は動画のコントロールで操作できます。動画にフォーカスすると←
          →でシーク、Spaceで再生/一時停止、Escで閉じます。
        </Dialog.Description>
      )}
      <div ref={stage} className="image-stage video-stage" tabIndex={0}>
        {url && !query.error && !error && (
          <video
            key={url}
            ref={player}
            className="full-video"
            src={url}
            controls
            playsInline
            preload="auto"
            autoPlay={autoFocus && videoAutoplay}
            onPlay={(event) => {
              if (!activity.current.active) event.currentTarget.pause();
            }}
            aria-label={asset.name}
            tabIndex={0}
            poster={
              asset.thumbnail ? convertFileSrc(asset.thumbnail) : undefined
            }
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              video.loop = loopShortVideos && video.duration <= 30;
              setDimensions({
                width: video.videoWidth,
                height: video.videoHeight,
              });
            }}
            onLoadedData={(event) => {
              setLoaded(url);
              if (!autoFocus && videoAutoplay && activity.current.active)
                void event.currentTarget.play().catch(() => {});
            }}
            onError={() => {
              if (compatibleVideo && !useCompatibleCopy) {
                setUseCompatibleCopy(true);
                return;
              }
              setError(
                compatibleVideo
                  ? "この動画を再生できません。形式・コーデックと ffmpeg の利用可否を確認してください。"
                  : "この動画を再生できません。形式またはコーデックが未対応の可能性があります。外部アプリで開いてください。",
              );
            }}
          />
        )}
        {!error && !query.error && (!url || loaded !== url) && (
          <div className="preview-status" role="status">
            {useCompatibleCopy ? "再生用の動画に変換しています…" : "動画を準備しています…"}
          </div>
        )}
        {(query.error || error) && (
          <div className="preview-status" role="alert">
            <p>{error || String(query.error)}</p>
            <button
              onClick={() => {
                setError("");
                setRetry((value) => value + 1);
                void query.refetch();
              }}
            >
              再試行
            </button>
          </div>
        )}
      </div>
      {!inline && (
        <div className="preview-bottom">
          <span>
            {dimensions?.width ?? info?.width ?? 0} ×{" "}
            {dimensions?.height ?? info?.height ?? 0}
          </span>
          <span>{asset.path}</span>
          {info?.codec && <span>{info.codec}</span>}
        </div>
      )}
    </Surface>
  );
  if (inline) return content;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        {content}
      </Dialog.Portal>
    </Dialog.Root>
  );
}
