import { isEditableTarget } from "./keyboard";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import type { Asset } from "./generated/Asset";
import type { AnnotationLayer } from "./generated/AnnotationLayer";
import type { AnnotationPage } from "./generated/AnnotationPage";
import type { AnnotationShape } from "./generated/AnnotationShape";
import type { AnnotationPoint } from "./generated/AnnotationPoint";
import type { AnnotationTarget } from "./inspector/InspectorExtras";
import type { PreviewInfo } from "./generated/PreviewInfo";
import {
  annotationPoint,
  appendStrokePoint,
  annotationRectangle,
  translateAnnotation,
} from "./annotationMath";
import { fitScale, zoomAt, type View } from "./previewMath";

type Tool = "select" | "rectangle" | "stroke" | "label" | "pan";
type History = {
  past: AnnotationShape[][];
  present: AnnotationShape[];
  future: AnnotationShape[][];
};
const emptyHistory = (): History => ({ past: [], present: [], future: [] });
type Gesture = {
  id: number;
  start: AnnotationPoint;
  draft?: AnnotationShape;
  original?: AnnotationShape;
  pan?: AnnotationPoint;
};
const toolNames: Record<Tool, string> = {
  select: "選択・移動",
  rectangle: "矩形",
  stroke: "手描き",
  label: "ラベル",
  pan: "画像を移動",
};

export function Annotations({
  asset,
  open,
  onClose,
  target,
}: {
  asset: Asset | null;
  open: boolean;
  onClose: () => void;
  target?: AnnotationTarget;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState<AnnotationPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [layer, setLayer] = useState<AnnotationLayer | null>(null);
  const [info, setInfo] = useState<PreviewInfo | null>(null);
  const [history, setHistory] = useState<History>(emptyHistory);
  const [dirty, setDirty] = useState(false);
  const [acceptChange, setAcceptChange] = useState(false);
  const [tool, setTool] = useState<Tool>("rectangle");
  const [color, setColor] = useState("#ffb347");
  const [thickness, setThickness] = useState(3);
  const [labelText, setLabelText] = useState("ラベル");
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<AnnotationShape | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 1, height: 1 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const generation = useRef(0);

  function fresh(page: AnnotationPage, info: PreviewInfo): AnnotationLayer {
    return {
      id: crypto.randomUUID(),
      asset_id: page.asset_id,
      name: "注釈",
      revision: 0,
      current_token: page.current_token,
      source_token: page.current_token,
      width: info.width,
      height: info.height,
      shapes: [],
      stale: false,
    };
  }
  async function load(nextOffset = 0, id?: string | null, shapeId?: string) {
    if (!asset) return;
    const version = ++generation.current;
    setLayer(null);
    setPage(null);
    setInfo(null);
    setHistory(emptyHistory());
    setNatural({ width: 0, height: 0 });
    setDirty(false);
    setSelected(null);
    setDraft(null);
    gesture.current = null;
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const [nextPage, nextInfo] = await Promise.all([
        invoke("annotation_layers", {
          assetId: asset.id,
          offset: nextOffset,
        }),
        invoke("preview_info", { id: asset.id, animate: false }),
      ]);
      const wanted = id === null ? null : (id ?? nextPage.layers[0]?.id);
      const nextLayer = wanted
        ? await invoke("annotation_layer", {
            assetId: asset.id,
            id: wanted,
          })
        : fresh(nextPage, nextInfo);
      if (generation.current !== version) return;
      setPage(nextPage);
      setInfo(nextInfo);
      setOffset(nextOffset);
      setLayer(nextLayer);
      setHistory({ past: [], present: nextLayer.shapes, future: [] });
      setDirty(false);
      setAcceptChange(false);
      const focused = nextLayer.shapes.find((shape) => shape.id === shapeId);
      setSelected(focused?.id ?? null);
      if (focused) {
        setTool("select");
        setColor(focused.color);
        setThickness(focused.thickness);
        if (focused.geometry.kind === "label")
          setLabelText(focused.geometry.text);
      }
      setDraft(null);
      gesture.current = null;
      setNatural({ width: 0, height: 0 });
    } catch (e) {
      if (generation.current === version) setError(String(e));
    } finally {
      if (generation.current === version) setLoading(false);
    }
  }
  useEffect(() => {
    if (open && asset) void load(0, target?.layerId, target?.shapeId);
    return () => {
      generation.current++;
      gesture.current = null;
    };
  }, [open, asset?.id, target?.layerId, target?.shapeId]);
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
    if (natural.width)
      setView({ x: 0, y: 0, scale: fitScale(natural, viewport) });
  }, [natural, viewport]);
  useEffect(() => {
    if (!stage) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (gesture.current) return;
      const rect = stage.getBoundingClientRect();
      setView((current) =>
        zoomAt(current, Math.exp(-event.deltaY * 0.0015), {
          x: event.clientX - rect.left - rect.width / 2,
          y: event.clientY - rect.top - rect.height / 2,
        }),
      );
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [stage]);

  function commit(shapes: AnnotationShape[]) {
    if (shapes.length > 1000) {
      setError("1つの注釈レイヤーは1000項目までです");
      return;
    }
    const points = shapes.reduce(
      (count, shape) =>
        count +
        (shape.geometry.kind === "stroke" ? shape.geometry.points.length : 0),
      0,
    );
    if (
      points > 100000 ||
      new TextEncoder().encode(JSON.stringify(shapes)).length > 1024 * 1024
    ) {
      setError(
        "このレイヤーの点数または容量が上限に達しました。保存して新しいレイヤーで続けてください",
      );
      return;
    }
    setHistory((current) => ({
      past: [...current.past.slice(-49), current.present],
      present: shapes,
      future: [],
    }));
    setDirty(true);
    setMessage("");
  }
  function undo() {
    gesture.current = null;
    setDraft(null);
    if (!history.past.length) return;
    setSelected(null);
    setHistory((current) =>
      current.past.length
        ? {
            past: current.past.slice(0, -1),
            present: current.past.at(-1)!,
            future: [current.present, ...current.future],
          }
        : current,
    );
    setDirty(true);
  }
  function redo() {
    if (!history.future.length) return;
    setSelected(null);
    setHistory((current) =>
      current.future.length
        ? {
            past: [...current.past, current.present],
            present: current.future[0],
            future: current.future.slice(1),
          }
        : current,
    );
    setDirty(true);
  }
  async function save(): Promise<boolean> {
    if (!layer || !natural.width || busy || gesture.current) return false;
    setBusy(true);
    setError("");
    try {
      const saved = await invoke("save_annotation_layer", {
        layer: {
          ...layer,
          shapes: history.present,
          width: natural.width,
          height: natural.height,
        },
        acceptSourceChange: acceptChange,
      });
      void queryClient.invalidateQueries();
      setLayer(saved);
      setDirty(false);
      setAcceptChange(false);
      setMessage("保存しました");
      setPage((current) =>
        current
          ? {
              ...current,
              total: current.total + (layer.revision === 0 ? 1 : 0),
              layers: [
                {
                  id: saved.id,
                  name: saved.name,
                  revision: saved.revision,
                  stale: false,
                },
                ...current.layers.filter((item) => item.id !== saved.id),
              ].slice(0, 64),
            }
          : current,
      );
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function safely(action: () => void) {
    if (busy || loading || gesture.current) return;
    if (dirty && !(await save())) return;
    action();
  }
  function point(event: { clientX: number; clientY: number }) {
    return annotationPoint(
      { x: event.clientX, y: event.clientY },
      svg.current!.getBoundingClientRect(),
    );
  }
  function startShape(event: React.PointerEvent, shape?: AnnotationShape) {
    if (event.button !== 0 || busy || loading || !svg.current || !natural.width)
      return;
    stage?.focus();
    const start = point(event);
    if (shape && tool === "select") {
      event.stopPropagation();
      event.preventDefault();
      setSelected(shape.id);
      setColor(shape.color);
      setThickness(shape.thickness);
      if (shape.geometry.kind === "label") setLabelText(shape.geometry.text);
      gesture.current = {
        id: event.pointerId,
        start,
        original: shape,
        draft: shape,
      };
    } else if (tool === "pan") {
      gesture.current = {
        id: event.pointerId,
        start,
        pan: { x: event.clientX, y: event.clientY },
      };
    } else if (tool === "select") {
      setSelected(null);
      return;
    } else if (tool === "label") {
      if (!labelText.trim()) {
        setError("ラベルを入力してください");
        return;
      }
      const next: AnnotationShape = {
        id: crypto.randomUUID(),
        color,
        thickness,
        geometry: { kind: "label", ...start, text: labelText },
      };
      commit([...history.present, next]);
      setSelected(next.id);
      return;
    } else {
      const next: AnnotationShape = {
        id: crypto.randomUUID(),
        color,
        thickness,
        geometry:
          tool === "rectangle"
            ? annotationRectangle(start, start)
            : { kind: "stroke", points: [start] },
      };
      gesture.current = { id: event.pointerId, start, draft: next };
      setDraft(next);
    }
    stage?.setPointerCapture(event.pointerId);
  }
  function moveShape(event: React.PointerEvent) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId || !svg.current) return;
    if (current.pan) {
      const dx = event.clientX - current.pan.x,
        dy = event.clientY - current.pan.y;
      current.pan = { x: event.clientX, y: event.clientY };
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      return;
    }
    const next = point(event);
    if (!current.draft) return;
    const geometry = current.original
      ? translateAnnotation(
          current.original.geometry,
          next.x - current.start.x,
          next.y - current.start.y,
        )
      : current.draft.geometry.kind === "stroke"
        ? {
            kind: "stroke" as const,
            points: appendStrokePoint(current.draft.geometry.points, next),
          }
        : annotationRectangle(current.start, next);
    current.draft = { ...current.draft, geometry };
    setDraft(current.draft);
  }
  function finish(event: React.PointerEvent) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    setDraft(null);
    if (stage?.hasPointerCapture(event.pointerId))
      stage.releasePointerCapture(event.pointerId);
    const shape = current.draft;
    if (
      !shape ||
      (shape.geometry.kind === "rectangle" &&
        (!shape.geometry.width || !shape.geometry.height)) ||
      (shape.geometry.kind === "stroke" && shape.geometry.points.length < 2)
    )
      return;
    commit(
      current.original
        ? history.present.map((item) => (item.id === shape.id ? shape : item))
        : [...history.present, shape],
    );
    setSelected(shape.id);
  }
  function draw(shape: AnnotationShape) {
    const geometry = shape.geometry,
      w = natural.width,
      h = natural.height;
    const stroke = {
      stroke: shape.color,
      strokeWidth: shape.thickness / view.scale,
      fill: "none",
    };
    return (
      <g
        key={shape.id}
        className="annotation-shape"
        data-annotation-id={shape.id}
        data-selected={shape.id === selected}
        onPointerDown={(event) => tool === "select" && startShape(event, shape)}
      >
        {geometry.kind === "rectangle" ? (
          <rect
            x={geometry.x * w}
            y={geometry.y * h}
            width={geometry.width * w}
            height={geometry.height * h}
            {...stroke}
            fill={tool === "select" ? "transparent" : "none"}
          />
        ) : geometry.kind === "stroke" ? (
          <polyline
            points={geometry.points
              .map((p) => `${p.x * w},${p.y * h}`)
              .join(" ")}
            {...stroke}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <text
            x={geometry.x * w}
            y={geometry.y * h}
            fill={shape.color}
            fontSize={14 / view.scale}
          >
            {geometry.text}
          </text>
        )}
      </g>
    );
  }
  if (!open || !asset) return null;
  const transform = `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const url = info
    ? `${convertFileSrc(info.asset_id, "media")}?animate=0&v=${info.version}`
    : "";
  const shapes = history.present.map((shape) =>
    draft?.id === shape.id ? draft : shape,
  );
  const title = (shape: AnnotationShape, index: number) =>
    shape.geometry.kind === "label"
      ? shape.geometry.text
      : `${shape.geometry.kind === "rectangle" ? "矩形" : "手描き"} ${index + 1}`;
  return (
    <Dialog.Root
      open={open && !!asset}
      onOpenChange={(value) => {
        if (!value) void safely(onClose);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay annotation-backdrop" />
        <Dialog.Content
          className="annotation-dialog"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (gesture.current) {
              gesture.current = null;
              setDraft(null);
            } else void safely(onClose);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (
              isEditableTarget(event.target as HTMLElement, "input,textarea,select")
            )
              return;
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "z"
            ) {
              event.preventDefault();
              if (!busy) event.shiftKey ? redo() : undo();
            }
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "y"
            ) {
              event.preventDefault();
              if (!busy) redo();
            }
            if (event.key === "Delete" && selected && !busy) {
              event.preventDefault();
              commit(history.present.filter((shape) => shape.id !== selected));
              setSelected(null);
            }
          }}
        >
          <div className="image-toolbar">
            <Dialog.Title>画像の注釈 — {asset?.name}</Dialog.Title>
            <span role="status">{dirty ? "未保存" : message}</span>
            <button
              onClick={() => void save()}
              disabled={
                busy ||
                loading ||
                !layer ||
                !natural.width ||
                (!dirty && !layer.stale)
              }
            >
              保存
            </button>
            <button
              aria-label="注釈を閉じる"
              onClick={() => void safely(onClose)}
              disabled={busy}
            >
              ×
            </button>
          </div>
          <Dialog.Description className="preview-help">
            注釈はライブラリに保存されます。ホイールで拡大縮小、Ctrl+Zで元に戻す、Deleteで選択した注釈を削除できます。
          </Dialog.Description>
          {error && (
            <div className="annotation-error" role="alert">
              {error}{" "}
              <button
                disabled={busy}
                onClick={() =>
                  void load(offset, layer?.revision ? layer.id : null)
                }
              >
                編集を破棄して読み直す
              </button>
              <button onClick={onClose}>編集を破棄して閉じる</button>
            </div>
          )}
          {layer?.stale && (
            <label className="annotation-warning">
              <span>
                参照画像が変わっています。注釈の位置を確認してください。
              </span>
              <span>
                <input
                  type="checkbox"
                  checked={acceptChange}
                  onChange={(event) => {
                    setAcceptChange(event.target.checked);
                    setDirty(true);
                  }}
                />
                位置を確認しました
              </span>
            </label>
          )}
          <div className="annotation-workspace">
            <div className="annotation-sidebar">
              <fieldset disabled={busy || loading}>
                <label>
                  注釈レイヤー
                  <select
                    aria-label="注釈レイヤー"
                    value={layer?.id ?? ""}
                    onChange={(event) => {
                      const id = event.target.value;
                      void safely(() => {
                        void load(offset, id);
                      });
                    }}
                  >
                    {layer &&
                      !page?.layers.some((item) => item.id === layer.id) && (
                        <option value={layer.id}>{layer.name}（新規）</option>
                      )}
                    {page?.layers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.stale ? "（画像変更）" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  onClick={() =>
                    void safely(() => {
                      void load(offset, null);
                    })
                  }
                >
                  新しいレイヤー
                </button>
                <div>
                  <button
                    disabled={offset === 0}
                    onClick={() =>
                      void safely(() => {
                        void load(Math.max(0, offset - 64));
                      })
                    }
                  >
                    前のレイヤー
                  </button>
                  <button
                    disabled={!page || offset + 64 >= page.total}
                    onClick={() =>
                      void safely(() => {
                        void load(offset + 64);
                      })
                    }
                  >
                    次のレイヤー
                  </button>
                </div>
                <label>
                  名前
                  <input
                    aria-label="注釈名"
                    disabled={!layer}
                    maxLength={128}
                    value={layer?.name ?? ""}
                    onChange={(event) => {
                      if (layer)
                        setLayer({ ...layer, name: event.target.value });
                      setDirty(true);
                    }}
                  />
                </label>
                <div className="annotation-tools">
                  {(Object.keys(toolNames) as Tool[]).map((key) => (
                    <button
                      key={key}
                      aria-pressed={tool === key}
                      onClick={() => {
                        setTool(key);
                        gesture.current = null;
                        setDraft(null);
                      }}
                    >
                      {toolNames[key]}
                    </button>
                  ))}
                </div>
                <label>
                  色
                  <input
                    type="color"
                    aria-label="注釈の色"
                    value={color}
                    onChange={(event) => {
                      setColor(event.target.value);
                      if (selected)
                        commit(
                          history.present.map((shape) =>
                            shape.id === selected
                              ? { ...shape, color: event.target.value }
                              : shape,
                          ),
                        );
                    }}
                  />
                </label>
                <label>
                  線の太さ
                  <select
                    aria-label="注釈の線の太さ"
                    value={thickness}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setThickness(value);
                      if (selected)
                        commit(
                          history.present.map((shape) =>
                            shape.id === selected
                              ? { ...shape, thickness: value }
                              : shape,
                          ),
                        );
                    }}
                  >
                    {[1, 2, 3, 4, 8, 12, 16].map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </label>
                <label>
                  ラベルの文字
                  <input
                    aria-label="注釈の文字"
                    maxLength={2000}
                    value={labelText}
                    onChange={(event) => {
                      setLabelText(event.target.value);
                      if (selected)
                        commit(
                          history.present.map((shape) =>
                            shape.id === selected &&
                            shape.geometry.kind === "label"
                              ? {
                                  ...shape,
                                  geometry: {
                                    ...shape.geometry,
                                    text: event.target.value,
                                  },
                                }
                              : shape,
                          ),
                        );
                    }}
                  />
                </label>
                <div>
                  <button disabled={!history.past.length} onClick={undo}>
                    元に戻す
                  </button>
                  <button disabled={!history.future.length} onClick={redo}>
                    やり直す
                  </button>
                </div>
                <button
                  disabled={!selected}
                  onClick={() => {
                    commit(
                      history.present.filter((shape) => shape.id !== selected),
                    );
                    setSelected(null);
                  }}
                >
                  選択した注釈を削除
                </button>
                <p>{history.present.length} / 1000 項目</p>
                <div className="annotation-items">
                  {history.present.map((shape, index) => (
                    <button
                      key={shape.id}
                      aria-pressed={selected === shape.id}
                      onClick={() => {
                        setSelected(shape.id);
                        setTool("select");
                        setColor(shape.color);
                        setThickness(shape.thickness);
                        if (shape.geometry.kind === "label")
                          setLabelText(shape.geometry.text);
                      }}
                    >
                      {title(shape, index)}
                    </button>
                  ))}
                </div>
                <button
                  disabled={!layer?.revision}
                  onClick={async () => {
                    if (!layer || busy) return;
                    setBusy(true);
                    try {
                      await invoke("delete_annotation_layer", {
                        assetId: layer.asset_id,
                        id: layer.id,
                        revision: layer.revision,
                      });
                      void queryClient.invalidateQueries();
                      await load(0);
                    } catch (e) {
                      setError(String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  このレイヤーを削除
                </button>
              </fieldset>
            </div>
            <div className="annotation-main">
              <div className="annotation-zoom">
                <button
                  onClick={() =>
                    setView((current) => zoomAt(current, 0.8, { x: 0, y: 0 }))
                  }
                >
                  縮小
                </button>
                <span>{Math.round(view.scale * 100)}%</span>
                <button
                  onClick={() =>
                    setView((current) => zoomAt(current, 1.25, { x: 0, y: 0 }))
                  }
                >
                  拡大
                </button>
                <button
                  onClick={() =>
                    setView({ x: 0, y: 0, scale: fitScale(natural, viewport) })
                  }
                >
                  画面に合わせる
                </button>
              </div>
              <div
                ref={setStage}
                className="image-stage annotation-stage"
                tabIndex={0}
                data-tool={tool}
                onPointerDown={(event) => startShape(event)}
                onPointerMove={moveShape}
                onPointerUp={finish}
                onPointerCancel={() => {
                  gesture.current = null;
                  setDraft(null);
                }}
              >
                {url && !loading && (
                  <>
                    <img
                      className="full-image"
                      draggable={false}
                      src={url}
                      alt={asset?.name}
                      style={{
                        width: natural.width || info?.width,
                        height: natural.height || info?.height,
                        transform,
                      }}
                      onLoad={(event) =>
                        setNatural({
                          width: event.currentTarget.naturalWidth,
                          height: event.currentTarget.naturalHeight,
                        })
                      }
                      onError={() =>
                        setError("参照画像を表示できません。読み直してください")
                      }
                    />
                    {natural.width > 0 && (
                      <svg
                        ref={svg}
                        className="annotation-overlay"
                        aria-label="注釈の描画面"
                        viewBox={`0 0 ${natural.width} ${natural.height}`}
                        style={{
                          width: natural.width,
                          height: natural.height,
                          transform,
                          pointerEvents: tool === "pan" ? "none" : "auto",
                        }}
                      >
                        {shapes.map(draw)}
                        {draft &&
                          !history.present.some(
                            (shape) => shape.id === draft.id,
                          ) &&
                          draw(draft)}
                      </svg>
                    )}
                  </>
                )}
                {loading && (
                  <div className="preview-status" role="status">
                    注釈を読み込んでいます…
                  </div>
                )}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
