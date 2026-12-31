import { useReaderLoad } from "./readerLoad";
import { useReaderActivity } from "./readerActivity";
import { isUnregistered } from "../externalAsset";
import { queryKeys } from "../queryKeys";
import { isDialogOpen, shouldIgnoreKey } from "../keyboard";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "../ipc";
import { Annotations } from "./Annotations";
import { fitScale, zoomAt, type View } from "./previewMath";
import type { Asset } from "../generated/Asset";
import type { AnnotationTarget } from "../inspector/InspectorExtras";

type Props = {
  asset: Asset;
  onClose: () => void;
  onNavigate: (delta: number) => void;
  canPrevious: boolean;
  canNext: boolean;
  annotationTarget?: AnnotationTarget;
  inline?: boolean;
};
export function ImagePopup({
  asset,
  onClose,
  onNavigate,
  canPrevious,
  canNext,
  annotationTarget,
  inline = false,
}: Props) {
  const { active, autoFocus } = useReaderActivity();
  const [animate, setAnimate] = useState(true),
    [fit, setFit] = useState(true),
    [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 }),
    [annotation, setAnnotation] = useState(!!annotationTarget);
  useEffect(() => {
    if (annotationTarget) setAnnotation(true);
  }, [annotationTarget]);
  const [stage, setStage] = useState<HTMLDivElement | null>(null),
    [viewport, setViewport] = useState({ width: 0, height: 0 }),
    [natural, setNatural] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(""),
    // The full image whose fade-in has finished; the thumbnail stays beneath
    // it until then, so the swap never shows the backdrop through.
    [settled, setSettled] = useState(""),
    [error, setError] = useState(""),
    [restart, setRestart] = useState(0),
    [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRoot = useRef<HTMLDivElement>(null);
  // How changes of `view` are shown: "open" grows the image out of its tile,
  // "zoom" eases each zoom step, "none" follows the pointer while panning.
  const [motion, setMotion] = useState<"none" | "open" | "zoom">("none");
  const opened = useRef(inline);
  // While the first image grows out of its tile, the grid thumbnail is shown;
  // the full image is loaded only afterwards, so its decoding cannot make the
  // growth stutter.
  const [growing, setGrowing] = useState(!inline && !!asset.thumbnail);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{
      id: number;
      x: number;
      y: number;
      startX: number;
      startY: number;
    } | null>(null),
    moved = useRef(false);
  const query = useQuery({
    queryKey: queryKeys.preview(asset.id, asset.thumbnail, animate, 0),
    queryFn: () => invoke("preview_info", { id: asset.id, animate, page: 0 }),
    staleTime: 30000,
    retry: false,
  });
  const info = query.data;
  const url = info
    ? `${convertFileSrc(asset.id, "media")}?animate=${animate ? 1 : 0}&v=${info.version}&restart=${restart}`
    : "";
  useReaderLoad(!!url && loaded === url, !!query.error || !!error);
  useEffect(() => {
    setFit(true);
    setView({ scale: 1, x: 0, y: 0 });
    setNatural({ width: 0, height: 0 });
    setLoaded("");
    setError("");
    setAnimate(true);
    setMenu(null);
    setAnnotation(!!annotationTarget);
    setMotion("none");
  }, [asset.id]);
  useEffect(() => {
    if (!active || !stage) return;
    const observer = new ResizeObserver(([entry]) =>
      setViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(stage);
    return () => observer.disconnect();
  }, [active, stage]);
  useEffect(() => {
    if (active && autoFocus && inline) stage?.focus({ preventScroll: true });
  }, [active, autoFocus, inline, stage, asset.id]);
  const size = natural.width
    ? natural
    : info?.width
      ? { width: info.width, height: info.height }
      : { width: asset.width, height: asset.height };
  useEffect(() => {
    if (!active || !fit || !size.width || !viewport.width || !stage) return;
    const fitted = { scale: fitScale(size, viewport), x: 0, y: 0 };
    if (opened.current) {
      setView(fitted);
      return;
    }
    // The first image opens out of its tile in the grid.
    opened.current = true;
    const tile = document
      .querySelector(`[data-asset-id="${CSS.escape(asset.id)}"] img`)
      ?.getBoundingClientRect();
    const box = stage.getBoundingClientRect();
    const start =
      tile && tile.width > 0
        ? {
            scale: Math.min(tile.width / size.width, tile.height / size.height),
            x: tile.left + tile.width / 2 - (box.left + box.width / 2),
            y: tile.top + tile.height / 2 - (box.top + box.height / 2),
          }
        : { ...fitted, scale: fitted.scale * 0.92 };
    setMotion("none");
    setView(fitted);
    // The layer holding the image animates from the tile to the fitted
    // place. Its keyframes are explicit, so this does not depend on a frame
    // with the start position having been painted.
    const k = start.scale / fitted.scale;
    const growth = layer.current?.animate(
      [
        {
          transform: `translate(${start.x}px, ${start.y}px) scale(${k})`,
          opacity: 0.4,
        },
        { transform: "none", opacity: 1 },
      ],
      {
        duration: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? 0
          : 320,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      },
    );
    // Opening the popup keeps the main thread busy for a moment; held at the
    // tile until two frames have been painted, the growth is never cut short.
    growth?.pause();
    // Decoding the pictures is the slow part; start once they are ready and
    // two frames have been painted (at most a short wait).
    let frames = 0;
    const begin = () => {
      const picture = layer.current?.querySelector("img");
      if ((!picture || !picture.complete) && frames++ < 15) {
        requestAnimationFrame(begin);
        return;
      }
      requestAnimationFrame(() => {
        growth?.play();
        // A slow first frame would show the growth half done; start it over
        // from that frame instead.
        requestAnimationFrame(() => {
          if (growth && Number(growth.currentTime) > 40)
            growth.currentTime = 16;
        });
      });
    };
    requestAnimationFrame(begin);
    if (growth)
      growth.finished.then(
        () => setGrowing(false),
        () => setGrowing(false),
      );
    else setGrowing(false);
  }, [active, fit, size.width, size.height, viewport, stage]);
  useEffect(() => {
    if (!stage) return;
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest(".image-context-menu")) return;
      e.preventDefault();
      const box = stage.getBoundingClientRect();
      setFit(false);
      setMotion("zoom");
      setView((v) =>
        zoomAt(v, Math.exp(-e.deltaY * 0.0015), {
          x: e.clientX - box.left - box.width / 2,
          y: e.clientY - box.top - box.height / 2,
        }),
      );
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [stage]);
  useEffect(() => {
    if (!active) setMenu(null);
    else if (menu)
      menuRoot.current
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus();
  }, [active, menu]);
  function zoom(factor: number) {
    setFit(false);
    setMotion("zoom");
    setView((v) => zoomAt(v, factor, { x: 0, y: 0 }));
  }
  function actual() {
    setFit(false);
    setMotion("zoom");
    setView({ scale: 1, x: 0, y: 0 });
  }
  function fitImage() {
    setFit(true);
    setMotion("zoom");
    setView({ scale: fitScale(size, viewport), x: 0, y: 0 });
  }
  function dismissMenu() {
    setMenu(null);
    stage?.focus({ preventScroll: true });
  }
  function action(run: () => void) {
    dismissMenu();
    run();
  }
  async function external(reveal: boolean) {
    try {
      await invoke("open_asset", { id: asset.id, reveal });
    } catch (e) {
      setError(String(e));
    }
  }
  const Surface = inline ? "section" : Dialog.Content;
  const content = (
    <>
      <Surface
        className={inline ? "inline-media image-viewer" : "image-popup"}
        aria-label={inline ? asset.name : undefined}
        onClick={(e) => {
          if (!inline && e.target === e.currentTarget) {
            if (menu) dismissMenu();
            else onClose();
          }
        }}
        {...(!inline && {
          onEscapeKeyDown: (event: KeyboardEvent) => {
            if (menu) {
              event.preventDefault();
              dismissMenu();
            }
          },
        })}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({
            x: Math.max(8, Math.min(e.clientX, window.innerWidth - 238)),
            y: Math.max(8, Math.min(e.clientY, window.innerHeight - 450)),
          });
        }}
        onKeyDown={(e) => {
          if (
            inline &&
            e.key === "Escape" &&
            !annotation &&
            !shouldIgnoreKey(e, "defaultPrevented", "isComposing") &&
            !isDialogOpen()
          ) {
            e.preventDefault();
            if (menu) dismissMenu();
            else onClose();
            return;
          }
          if (menu || annotation) return;
          if (inline && (e.altKey || e.ctrlKey || e.metaKey)) return;
          if (e.key === "ArrowLeft" && canPrevious) {
            e.preventDefault();
            onNavigate(-1);
          } else if (e.key === "ArrowRight" && canNext) {
            e.preventDefault();
            onNavigate(1);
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
          } else if (!inline && e.code === "Space" && !e.repeat) {
            // Space opens the preview from the grid and closes it again.
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key.toLowerCase() === "p" && info?.can_animate) {
            e.preventDefault();
            setAnimate((v) => !v);
          }
        }}
      >
        {inline ? (
          <div className="image-toolbar" role="toolbar" aria-label="画像の操作">
            <button aria-label="縮小" onClick={() => zoom(0.8)}>
              −
            </button>
            <button aria-label="拡大" onClick={() => zoom(1.25)}>
              ＋
            </button>
            <button onClick={actual}>100%</button>
            <button onClick={fitImage}>画面に合わせる</button>
            {info?.can_animate && (
              <button onClick={() => setAnimate((v) => !v)}>
                {animate ? "静止表示" : "アニメーションを再生"}
              </button>
            )}
          </div>
        ) : (
          <>
            <Dialog.Title className="sr-only">{asset.name}</Dialog.Title>
            <Dialog.Description className="sr-only">
              クリック・スペース・Escで閉じる。ホイールで拡大縮小、ドラッグで移動、右クリックで操作メニュー。
            </Dialog.Description>
          </>
        )}
        <div
          ref={setStage}
          className={
            inline ? "image-popup-stage image-stage" : "image-popup-stage"
          }
          tabIndex={0}
          data-scale={view.scale}
          onClick={() => {
            if (moved.current) {
              moved.current = false;
              return;
            }
            if (menu) {
              dismissMenu();
              return;
            }
            if (!inline) onClose();
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || menu) return;
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            moved.current = false;
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              startX: e.clientX,
              startY: e.clientY,
            };
          }}
          onPointerMove={(e) => {
            const last = drag.current;
            if (!last || last.id !== e.pointerId) return;
            if (
              Math.hypot(e.clientX - last.startX, e.clientY - last.startY) > 4
            )
              moved.current = true;
            if (!moved.current) return;
            setFit(false);
            setMotion("none");
            setView((v) => ({
              ...v,
              x: v.x + e.clientX - last.x,
              y: v.y + e.clientY - last.y,
            }));
            drag.current = { ...last, x: e.clientX, y: e.clientY };
          }}
          onPointerUp={(e) => {
            drag.current = null;
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            drag.current = null;
            moved.current = true;
          }}
        >
          <div className="image-popup-layer" ref={layer}>
            {asset.thumbnail && !error && settled !== url && size.width > 0 && (
              // Shown at once (it is already loaded for the grid) until the
              // full image arrives, so opening never waits on a blank screen.
              <img
                className="image-popup-placeholder"
                data-motion={motion}
                draggable={false}
                src={convertFileSrc(asset.thumbnail)}
                alt=""
                style={{
                  width: size.width,
                  height: size.height,
                  transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                }}
              />
            )}
            {url && !query.error && !error && !growing && (
              <img
                key={url}
                className="full-image"
                data-motion={motion}
                data-loaded={loaded === url || undefined}
                draggable={false}
                src={url}
                alt={asset.name}
                style={{
                  width: size.width,
                  height: size.height,
                  transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                }}
                onLoad={(e) => {
                  setNatural({
                    width: e.currentTarget.naturalWidth,
                    height: e.currentTarget.naturalHeight,
                  });
                  setLoaded(url);
                  setTimeout(() => setSettled(url), 400);
                }}
                onTransitionEnd={(e) => {
                  if (e.propertyName === "opacity" && loaded === url)
                    setSettled(url);
                }}
                onError={() =>
                  setError(
                    "画像を表示できません。右クリックメニューから再試行するか、外部アプリで開いてください。",
                  )
                }
              />
            )}
          </div>
          {!error && !query.error && loaded !== url && !asset.thumbnail && (
            <span className="image-popup-status" role="status">
              読み込み中…
            </span>
          )}
          {(error || query.error) && (
            <p className="image-popup-status" role="alert">
              {error || String(query.error)}
            </p>
          )}
        </div>
        {menu && (
          <div
            ref={menuRoot}
            className="image-context-menu"
            role="menu"
            aria-label="画像の操作"
            style={{ left: menu.x, top: menu.y }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onKeyDown={(e) => {
              const buttons = [
                ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button:not(:disabled)",
                ),
              ];
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
                e.preventDefault();
                e.stopPropagation();
                buttons[
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? buttons.length - 1
                      : (index +
                          (e.key === "ArrowDown" ? 1 : -1) +
                          buttons.length) %
                        buttons.length
                ]?.focus();
              }
            }}
          >
            <button role="menuitem" onClick={() => action(() => zoom(1.25))}>
              拡大 <small>＋</small>
            </button>
            <button role="menuitem" onClick={() => action(() => zoom(0.8))}>
              縮小 <small>−</small>
            </button>
            <button role="menuitem" onClick={() => action(actual)}>
              実際のサイズ <small>100%</small>
            </button>
            <button role="menuitem" onClick={() => action(fitImage)}>
              画面に合わせる
            </button>
            <hr />
            <button
              role="menuitem"
              disabled={!canPrevious}
              onClick={() => action(() => onNavigate(-1))}
            >
              前の画像 <small>←</small>
            </button>
            <button
              role="menuitem"
              disabled={!canNext}
              onClick={() => action(() => onNavigate(1))}
            >
              次の画像 <small>→</small>
            </button>
            {info?.can_animate && (
              <>
                <hr />
                <button
                  role="menuitem"
                  onClick={() => action(() => setAnimate((v) => !v))}
                >
                  {animate ? "静止表示" : "アニメーションを再生"}{" "}
                  <small>P</small>
                </button>
                <button
                  role="menuitem"
                  onClick={() =>
                    action(() => {
                      setAnimate(true);
                      setRestart((v) => v + 1);
                    })
                  }
                >
                  先頭から再生
                </button>
              </>
            )}
            <hr />
            {!isUnregistered(asset.id) && <>
            <button
              role="menuitem"
              disabled={!info || !!error || !!query.error}
              onClick={() => action(() => setAnnotation(true))}
            >
              画像に注釈
            </button>
            <button
              role="menuitem"
              onClick={() => action(() => void external(false))}
            >
              外部アプリで開く
            </button>
            <button
              role="menuitem"
              onClick={() => action(() => void external(true))}
            >
              保存場所を開く
            </button>
            </>}
            {(error || query.error) && (
              <button
                role="menuitem"
                onClick={() =>
                  action(() => {
                    setError("");
                    setRestart((v) => v + 1);
                    void query.refetch();
                  })
                }
              >
                再試行
              </button>
            )}
            <hr />
            <button role="menuitem" onClick={onClose}>
              閉じる <small>Esc</small>
            </button>
          </div>
        )}
      </Surface>
      <Annotations
        asset={asset}
        target={annotationTarget}
        open={annotation}
        onClose={() => setAnnotation(false)}
      />
    </>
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
        <Dialog.Overlay className="image-popup-backdrop" />
        {content}
      </Dialog.Portal>
    </Dialog.Root>
  );
}
