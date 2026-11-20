import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import type { Asset } from "./generated/Asset";
import type { PreviewInfo } from "./generated/PreviewInfo";
import { fitScale, zoomAt, type View } from "./previewMath";
import { ImagePopup } from "./ImagePopup";
import { Annotations } from "./Annotations";
import { useSettings } from "./settings/settingsStore";
import type { AnnotationTarget } from "./inspector/InspectorExtras";
type PreviewProps = {
  asset: Asset | null;
  open: boolean;
  onClose: () => void;
  onNavigate: (delta: number) => void;
  canPrevious: boolean;
  canNext: boolean;
  annotationTarget?: AnnotationTarget;
};
export function Preview(props: PreviewProps) {
  if (!props.open || !props.asset) return null;
  if (
    /\.pdf$/i.test(props.asset.path) ||
    props.asset.kind === "audio" ||
    props.asset.kind === "font" ||
    props.asset.kind === "document" ||
    props.asset.kind === "sheet"
  )
    return null;
  if (props.asset.kind !== "video")
    return <ImagePopup {...props} asset={props.asset} />;
  return <ImagePreview {...props} />;
}
function ImagePreview({
  asset,
  open,
  onClose,
  onNavigate,
  canPrevious,
  canNext,
}: {
  asset: Asset | null;
  open: boolean;
  onClose: () => void;
  onNavigate: (delta: number) => void;
  canPrevious: boolean;
  canNext: boolean;
}) {
  const [animate, setAnimate] = useState(true);
  const [documentPage, setDocumentPage] = useState({ id: "", index: 0 });
  const page = documentPage.id === asset?.id ? documentPage.index : 0;
  const isPdf = /\.pdf$/i.test(asset?.path ?? "");
  function changePage(index: number) {
    if (asset) setDocumentPage({ id: asset.id, index });
  }
  const [annotationOpen, setAnnotationOpen] = useState(false);
  const [fit, setFit] = useState(true);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [retry, setRetry] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const videoSettings = useSettings((s) => s.saved.preview);
  const query = useQuery({
    queryKey: ["preview", asset?.id, asset?.thumbnail, animate, page],
    queryFn: () => invoke("preview_info", { id: asset!.id, animate, page }),
    enabled: open && !!asset,
    staleTime: 30000,
    retry: false,
  });
  const info = query.data;
  const isVideo = asset?.kind === "video";
  const url = info
    ? `${convertFileSrc(info.asset_id, "media")}?animate=${animate ? 1 : 0}&page=${page}&v=${info.version}&r=${retry}`
    : "";
  useEffect(() => {
    setFit(true);
    setAnimate(true);
    setLoaded("");
    setMediaError("");
    setNatural({ width: 0, height: 0 });
    setAnnotationOpen(false);
  }, [asset?.id, page]);
  useEffect(() => {
    setMediaError("");
  }, [url]);
  useEffect(() => {
    if (!stage) return;
    const observer = new ResizeObserver((entries) =>
      setViewport({
        width: entries[0].contentRect.width,
        height: entries[0].contentRect.height,
      }),
    );
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage]);
  useEffect(() => {
    if (fit && natural.width && viewport.width)
      setView({ scale: fitScale(natural, viewport), x: 0, y: 0 });
  }, [fit, natural, viewport]);
  useEffect(() => {
    if (!stage || isVideo) return;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const rect = stage!.getBoundingClientRect();
      setFit(false);
      setView((v) =>
        zoomAt(v, Math.exp(-e.deltaY * 0.0015), {
          x: e.clientX - rect.left - rect.width / 2,
          y: e.clientY - rect.top - rect.height / 2,
        }),
      );
    }
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [stage, isVideo]);
  function zoom(factor: number) {
    setFit(false);
    setView((v) => zoomAt(v, factor, { x: 0, y: 0 }));
  }
  function actual() {
    setFit(false);
    setView({ scale: 1, x: 0, y: 0 });
  }
  function fitImage() {
    setFit(true);
    setView({ scale: fitScale(natural, viewport), x: 0, y: 0 });
  }
  async function external(reveal = false) {
    if (!asset) return;
    try {
      await invoke("open_asset", { id: asset.id, reveal });
    } catch (e) {
      setMediaError(String(e));
    }
  }
  return (
    <Dialog.Root
      open={open && !!asset}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="image-dialog"
          onKeyDown={(e) => {
            if (annotationOpen) return;
            if (
              (e.target as HTMLElement).closest(
                "input,textarea,select,video,[contenteditable=true]",
              )
            )
              return;
            if (isPdf && e.key === "PageUp" && page > 0 && !query.isFetching) {
              e.preventDefault();
              changePage(page - 1);
            } else if (
              isPdf &&
              e.key === "PageDown" &&
              page + 1 < (info?.page_count ?? 0) &&
              !query.isFetching
            ) {
              e.preventDefault();
              changePage(page + 1);
            } else if (e.key === "ArrowLeft" && canPrevious) {
              e.preventDefault();
              onNavigate(-1);
            } else if (e.key === "ArrowRight" && canNext) {
              e.preventDefault();
              onNavigate(1);
            } else if (isVideo) {
              if (
                e.code === "Space" &&
                !(e.target as HTMLElement).closest("button")
              ) {
                e.preventDefault();
                if (player.current?.paused)
                  void player.current
                    .play()
                    .catch((error) => setMediaError(String(error)));
                else player.current?.pause();
              }
            } else if (e.key === "+" || e.key === "=") {
              e.preventDefault();
              zoom(1.25);
            } else if (e.key === "-") {
              e.preventDefault();
              zoom(0.8);
            } else if (e.key === "0" || e.key === "f") {
              e.preventDefault();
              fitImage();
            } else if (e.key === "1") {
              e.preventDefault();
              actual();
            } else if (
              e.code === "Space" &&
              info?.can_animate &&
              !(e.target as HTMLElement).closest("button")
            ) {
              e.preventDefault();
              setAnimate((v) => !v);
            }
          }}
        >
          <div className="image-toolbar">
            <Dialog.Title>{asset?.name}</Dialog.Title>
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
            {!isVideo && (
              <>
                <button aria-label="縮小" onClick={() => zoom(0.8)}>
                  −
                </button>
                <span className="zoom-value">
                  {(view.scale * 100).toFixed(view.scale < 0.1 ? 1 : 0)}%
                </span>
                <button aria-label="拡大" onClick={() => zoom(1.25)}>
                  ＋
                </button>
                <button onClick={actual}>100%</button>
                <button onClick={fitImage}>画面に合わせる</button>
                {!isPdf && (
                  <button
                    disabled={!info || !!query.error || !!mediaError}
                    onClick={() => setAnnotationOpen(true)}
                  >
                    注釈
                  </button>
                )}
                {info?.can_animate && (
                  <button onClick={() => setAnimate((v) => !v)}>
                    {animate ? "静止表示" : "アニメーション表示"}
                  </button>
                )}
              </>
            )}
            <button onClick={() => external()}>外部アプリで開く</button>
            <button onClick={() => external(true)}>保存場所</button>
            <Dialog.Close asChild>
              <button aria-label="プレビューを閉じる">×</button>
            </Dialog.Close>
          </div>
          {isPdf && (
            <div
              className="document-navigation"
              role="group"
              aria-label="PDFのページ"
            >
              <span>PDF</span>
              <button
                aria-label="前のページ"
                disabled={page === 0 || query.isFetching}
                onClick={() => changePage(page - 1)}
              >
                ‹
              </button>
              <label>
                ページ
                <input
                  aria-label="PDFのページ番号"
                  key={`${asset?.id}-${page}`}
                  type="number"
                  min={1}
                  max={info?.page_count ?? page + 1}
                  defaultValue={page + 1}
                  disabled={!info || query.isFetching}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={(e) => {
                    const n = Number(e.target.value);
                    if (
                      Number.isInteger(n) &&
                      n >= 1 &&
                      n <= (info?.page_count ?? 1)
                    )
                      changePage(n - 1);
                    else e.currentTarget.value = String(page + 1);
                  }}
                />
              </label>
              <span>/ {info?.page_count ?? "…"}</span>
              <button
                aria-label="次のページ"
                disabled={
                  !info?.page_count ||
                  page + 1 >= info.page_count ||
                  query.isFetching
                }
                onClick={() => changePage(page + 1)}
              >
                ›
              </button>
              <small>ページごとに表示・拡大できます</small>
            </div>
          )}
          <Dialog.Description className="preview-help">
            {isPdf
              ? "PageUp / PageDownでページ送り、ホイールで拡大縮小、ドラッグで移動できます。"
              : isVideo
                ? "再生・シーク・音量は動画のコントロールで操作できます。動画にフォーカスすると← →でシーク、Spaceで再生/一時停止、Escで閉じます。"
                : "ホイールで拡大縮小、ドラッグで移動、← → で画像送り、Escで閉じます。"}
          </Dialog.Description>
          <div
            ref={setStage}
            className={`image-stage${isVideo ? " video-stage" : ""}`}
            tabIndex={0}
            data-dragging={dragging}
            onDoubleClick={() => {
              if (!isVideo) view.scale === 1 ? fitImage() : actual();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || isVideo) return;
              e.currentTarget.focus();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
              setDragging(true);
            }}
            onPointerMove={(e) => {
              const last = drag.current;
              if (!last || last.id !== e.pointerId) return;
              const dx = e.clientX - last.x,
                dy = e.clientY - last.y;
              drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
              setFit(false);
              setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                e.currentTarget.releasePointerCapture(e.pointerId);
              drag.current = null;
              setDragging(false);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setDragging(false);
            }}
          >
            {url && !query.error && !mediaError && !isVideo && (
              <img
                draggable={false}
                src={url}
                alt={asset?.name}
                className="full-image"
                style={{
                  width: natural.width || info?.width,
                  height: natural.height || info?.height,
                  transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                  visibility: loaded === url ? "visible" : "hidden",
                }}
                onLoad={(e) => {
                  const dimensions = {
                    width: e.currentTarget.naturalWidth,
                    height: e.currentTarget.naturalHeight,
                  };
                  setNatural(dimensions);
                  if (fit)
                    setView({
                      scale: fitScale(dimensions, viewport),
                      x: 0,
                      y: 0,
                    });
                  setLoaded(url);
                }}
                onError={() =>
                  setMediaError(
                    "画像を表示できません。再試行するか、外部アプリで開いてください。",
                  )
                }
              />
            )}
            {url && !query.error && !mediaError && isVideo && (
              <video
                key={url}
                ref={player}
                className="full-video"
                src={url}
                controls
                playsInline
                preload="auto"
                // 環境設定 → プレビュー → ビデオ.
                autoPlay={videoSettings.videoAutoplay}
                aria-label={asset?.name}
                tabIndex={0}
                poster={
                  asset?.thumbnail ? convertFileSrc(asset.thumbnail) : undefined
                }
                onLoadedMetadata={(e) => {
                  e.currentTarget.loop =
                    videoSettings.loopShortVideos &&
                    e.currentTarget.duration <= 30;
                  setNatural({
                    width: e.currentTarget.videoWidth,
                    height: e.currentTarget.videoHeight,
                  });
                }}
                onLoadedData={() => setLoaded(url)}
                onError={() =>
                  setMediaError(
                    "この動画を再生できません。形式またはコーデックが未対応の可能性があります。外部アプリで開いてください。",
                  )
                }
              />
            )}
            {(query.isLoading ||
              (!mediaError && !query.error && loaded !== url)) && (
              <div className="preview-status" role="status">
                {isVideo ? "動画を準備しています…" : "画像を準備しています…"}
              </div>
            )}
            {(query.error || mediaError) && (
              <div className="preview-status" role="alert">
                <p>{mediaError || String(query.error)}</p>
                <button
                  onClick={() => {
                    setMediaError("");
                    setRetry((v) => v + 1);
                    void query.refetch();
                  }}
                >
                  再試行
                </button>
              </div>
            )}
          </div>
          <div className="preview-bottom">
            <span>
              {natural.width || info?.width || 0} ×{" "}
              {natural.height || info?.height || 0}
            </span>
            <span>{asset?.path}</span>
            {isVideo && info?.codec && <span>{info.codec}</span>}
          </div>
        </Dialog.Content>
        <Annotations
          asset={asset}
          open={open && annotationOpen}
          onClose={() => setAnnotationOpen(false)}
        />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
