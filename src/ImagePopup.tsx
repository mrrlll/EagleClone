import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import { Annotations } from "./Annotations";
import { fitScale, zoomAt, type View } from "./previewMath";
import type { Asset } from "./generated/Asset";

type Props = {
  asset: Asset;
  onClose: () => void;
  onNavigate: (delta: number) => void;
  canPrevious: boolean;
  canNext: boolean;
};
export function ImagePopup({
  asset,
  onClose,
  onNavigate,
  canPrevious,
  canNext,
}: Props) {
  const [animate, setAnimate] = useState(true),
    [fit, setFit] = useState(true),
    [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 }),
    [annotation, setAnnotation] = useState(false);
  const [stage, setStage] = useState<HTMLDivElement | null>(null),
    [viewport, setViewport] = useState({ width: 0, height: 0 }),
    [natural, setNatural] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(""),
    [error, setError] = useState(""),
    [restart, setRestart] = useState(0),
    [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRoot = useRef<HTMLDivElement>(null);
  const drag = useRef<{
      id: number;
      x: number;
      y: number;
      startX: number;
      startY: number;
    } | null>(null),
    moved = useRef(false);
  const query = useQuery({
    queryKey: ["preview", asset.id, asset.thumbnail, animate, 0],
    queryFn: () => invoke("preview_info", { id: asset.id, animate, page: 0 }),
    staleTime: 30000,
    retry: false,
  });
  const info = query.data;
  const url = info
    ? `${convertFileSrc(asset.id, "media")}?animate=${animate ? 1 : 0}&v=${info.version}&restart=${restart}`
    : "";
  useEffect(() => {
    setFit(true);
    setView({ scale: 1, x: 0, y: 0 });
    setNatural({ width: 0, height: 0 });
    setLoaded("");
    setError("");
    setAnimate(true);
    setMenu(null);
    setAnnotation(false);
  }, [asset.id]);
  useEffect(() => {
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) =>
      setViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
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
    if (!stage) return;
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest(".image-context-menu")) return;
      e.preventDefault();
      const box = stage.getBoundingClientRect();
      setFit(false);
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
    if (menu)
      menuRoot.current
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus();
  }, [menu]);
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
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="image-popup-backdrop" />
        <Dialog.Content
          className="image-popup"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              if (menu) dismissMenu();
              else onClose();
            }
          }}
          onEscapeKeyDown={(e) => {
            if (menu) {
              e.preventDefault();
              dismissMenu();
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({
              x: Math.max(8, Math.min(e.clientX, window.innerWidth - 238)),
              y: Math.max(8, Math.min(e.clientY, window.innerHeight - 450)),
            });
          }}
          onKeyDown={(e) => {
            if (menu || annotation) return;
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
            } else if (e.code === "Space" && !e.repeat) {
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
          <Dialog.Title className="sr-only">{asset.name}</Dialog.Title>
          <Dialog.Description className="sr-only">
            クリック・スペース・Escで閉じる。ホイールで拡大縮小、ドラッグで移動、右クリックで操作メニュー。
          </Dialog.Description>
          <div
            ref={setStage}
            className="image-popup-stage"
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
              onClose();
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
            {url && !query.error && !error && (
              <img
                key={url}
                className="full-image"
                draggable={false}
                src={url}
                alt={asset.name}
                style={{
                  width: natural.width || info?.width,
                  height: natural.height || info?.height,
                  transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                  visibility: loaded === url ? "visible" : "hidden",
                }}
                onLoad={(e) => {
                  setNatural({
                    width: e.currentTarget.naturalWidth,
                    height: e.currentTarget.naturalHeight,
                  });
                  setLoaded(url);
                }}
                onError={() =>
                  setError(
                    "画像を表示できません。右クリックメニューから再試行するか、外部アプリで開いてください。",
                  )
                }
              />
            )}
            {!error && !query.error && loaded !== url && (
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
                    {animate ? "静止表示" : "アニメーションを再生"} <small>P</small>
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
        </Dialog.Content>
        <Annotations
          asset={asset}
          open={annotation}
          onClose={() => setAnnotation(false)}
        />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
