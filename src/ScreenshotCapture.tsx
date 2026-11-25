import { queryKeys } from "./queryKeys";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Icon } from "./Icon";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import { useQueryClient } from "@tanstack/react-query";
import type { ScreenDraft } from "./generated/ScreenDraft";
import type { CaptureRect } from "./generated/CaptureRect";
import type { SavedCapture } from "./generated/SavedCapture";

function bounded(
  rect: CaptureRect,
  width: number,
  height: number,
): CaptureRect {
  const x = Math.max(0, Math.min(width - 1, Math.round(rect.x) || 0));
  const y = Math.max(0, Math.min(height - 1, Math.round(rect.y) || 0));
  return {
    x,
    y,
    width: Math.max(1, Math.min(width - x, Math.round(rect.width) || 1)),
    height: Math.max(1, Math.min(height - y, Math.round(rect.height) || 1)),
  };
}
export const screenshotCaptureLabel = "画面を撮影";

export function ScreenshotCapture({ ref }: { ref?: Ref<() => void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<ScreenDraft | null>(null);
  const [rect, setRect] = useState<CaptureRect>({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  const [message, setMessage] = useState("");
  const image = useRef<HTMLImageElement>(null);
  const active = useRef<string | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const query = useQueryClient();
  useEffect(
    () => () => {
      if (active.current)
        void invoke("discard_screen_capture", { id: active.current }).catch(
          () => {},
        );
    },
    [],
  );
  function close(next: boolean) {
    if (busy) return;
    start.current = null;
    setOpen(next);
    if (!next && active.current) {
      void invoke("discard_screen_capture", { id: active.current }).catch(
        () => {},
      );
      active.current = null;
      setDraft(null);
    }
  }
  async function capture() {
    start.current = null;
    setOpen(true);
    setBusy(true);
    setMessage("");
    setDraft(null);
    active.current = null;
    try {
      const next = await invoke("prepare_screen_capture");
      active.current = next.id;
      setDraft(next);
      setRect({ x: 0, y: 0, width: next.width, height: next.height });
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function point(event: React.PointerEvent) {
    if (!draft || !image.current) return { x: 0, y: 0 };
    const box = image.current.getBoundingClientRect();
    return {
      x: Math.max(
        0,
        Math.min(
          draft.width,
          ((event.clientX - box.left) / box.width) * draft.width,
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          draft.height,
          ((event.clientY - box.top) / box.height) * draft.height,
        ),
      ),
    };
  }
  function update(event: React.PointerEvent) {
    if (busy || !start.current || !draft) return;
    const next = point(event),
      origin = start.current;
    const x = Math.floor(Math.min(origin.x, next.x)),
      y = Math.floor(Math.min(origin.y, next.y));
    setRect(
      bounded(
        {
          x,
          y,
          width: Math.ceil(Math.max(origin.x, next.x)) - x,
          height: Math.ceil(Math.max(origin.y, next.y)) - y,
        },
        draft.width,
        draft.height,
      ),
    );
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setMessage("");
    try {
      const path = await invoke("choose_capture_destination", {
        filename: `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`,
      });
      if (!path) return;
      const saved = await invoke("save_screen_capture", {
        id: draft.id,
        rect,
        path,
      });
      active.current = null;
      setDraft(null);
      setMessage(`保存して参照登録しました。\n${saved.path}`);
      for (const key of [queryKeys.assets(), queryKeys.folders(), queryKeys.tags(), queryKeys.capturePending()])
        await query.invalidateQueries({ queryKey: key });
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  useImperativeHandle(ref, () => () => void capture());
  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Trigger asChild>
        <button type="button" role="menuitem" onClick={() => void capture()}>
          <Icon name="camera" />
          {screenshotCaptureLabel}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="operation-dialog screenshot-dialog"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <Dialog.Title>スクリーンショットを収集</Dialog.Title>
          <Dialog.Description>
            アプリを一時的に隠して画面を撮影します。撮影画像をドラッグして範囲を選び、PNGとして保存できます。
          </Dialog.Description>
          {busy && <p role="status">処理しています…</p>}
          {message && (
            <p role="status" className="capture-message">
              {message}
            </p>
          )}
          {draft && (
            <>
              <div className="screen-preview-outer">
                <div
                  className="screen-preview"
                  style={{
                    width: `min(100%, ${(52 * draft.width) / draft.height}vh)`,
                  }}
                  onPointerDown={(event) => {
                    if (busy || event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    start.current = point(event);
                    update(event);
                  }}
                  onPointerMove={update}
                  onPointerUp={(event) => {
                    update(event);
                    start.current = null;
                    if (event.currentTarget.hasPointerCapture(event.pointerId))
                      event.currentTarget.releasePointerCapture(
                        event.pointerId,
                      );
                  }}
                  onPointerCancel={() => {
                    start.current = null;
                  }}
                  onLostPointerCapture={() => {
                    start.current = null;
                  }}
                >
                  <img
                    ref={image}
                    src={convertFileSrc(draft.preview_path)}
                    alt="撮影した画面。ドラッグして保存範囲を選択"
                    draggable={false}
                  />
                  <div
                    className="screen-selection"
                    style={{
                      left: `${(rect.x / draft.width) * 100}%`,
                      top: `${(rect.y / draft.height) * 100}%`,
                      width: `${(rect.width / draft.width) * 100}%`,
                      height: `${(rect.height / draft.height) * 100}%`,
                    }}
                  />
                </div>
              </div>
              <div className="screen-coordinates">
                {(
                  [
                    ["x", "左"],
                    ["y", "上"],
                    ["width", "幅"],
                    ["height", "高さ"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      disabled={busy}
                      aria-label={`撮影範囲の${label}`}
                      min={key === "width" || key === "height" ? 1 : 0}
                      step={1}
                      value={rect[key]}
                      onChange={(event) =>
                        setRect(
                          bounded(
                            { ...rect, [key]: Number(event.target.value) },
                            draft.width,
                            draft.height,
                          ),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              <small>
                {draft.width.toLocaleString()} × {draft.height.toLocaleString()}{" "}
                px の画面から {rect.width.toLocaleString()} ×{" "}
                {rect.height.toLocaleString()} px を保存 ·
                撮影画像は5分間保持します
              </small>
            </>
          )}
          <div className="collection-actions">
            <button disabled={busy || !draft} onClick={() => void save()}>
              選択範囲をPNGで保存
            </button>
            <button disabled={busy} onClick={() => void capture()}>
              撮り直す
            </button>
            {draft && (
              <button
                disabled={busy}
                onClick={() =>
                  setRect({
                    x: 0,
                    y: 0,
                    width: draft.width,
                    height: draft.height,
                  })
                }
              >
                画面全体を選ぶ
              </button>
            )}
            <Dialog.Close asChild>
              <button disabled={busy}>閉じる</button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
