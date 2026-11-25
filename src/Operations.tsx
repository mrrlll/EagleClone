import { queryKeys } from "./queryKeys";
import { fileName } from "./paths";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { invoke } from "./ipc";
import { open } from "@tauri-apps/plugin-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Asset } from "./generated/Asset";
import type { OperationPlan } from "./generated/OperationPlan";
import type { OperationRequest } from "./generated/OperationRequest";
import type { OperationState } from "./generated/OperationState";
import type { Selection } from "./generated/Selection";
import { renameAsset } from "./rename/renameStore";
import {
  cancelPlan,
  executePlan,
  useOperationPlanner,
} from "./useOperationPlanner";
const names: Record<string, string> = {
  rename: "実ファイル名の変更",
  move: "元ファイルの移動",
  copy: "ファイルのコピー",
  trash: "Windows のごみ箱へ移動",
  relink: "リンク先の再指定",
};
const states: Record<OperationState, string> = {
  planned: "実行前",
  executing: "実行中",
  prepared: "コピー検証済み",
  moved: "移動済み",
  trashed: "Windows のごみ箱へ移動済み",
  completed: "完了",
  needs_review: "確認が必要",
  cancelled: "中止",
};
export function FileOperations({
  asset,
  selection,
  count,
  onChanged,
  onError,
  externalPlan,
  externalAction,
  onCompleted,
}: {
  asset: Asset | null;
  selection: Selection;
  count: number;
  onChanged: (asset: Asset | null) => void;
  onError: (message: string) => void;
  externalPlan?: OperationPlan | null;
  externalAction?: "rename" | "move" | "trash" | "relink";
  onCompleted?: (plan: OperationPlan) => void;
}) {
  const qc = useQueryClient();
  const [visible, setVisible] = useState(false);
  const [rename, setRename] = useState(false);
  const [filename, setFilename] = useState("");
  const [plan, setPlan] = useState<OperationPlan | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const preparePlan = useOperationPlanner((next) => {
    setPlan(next);
    setRename(false);
    show();
  });
  useEffect(() => {
    if (externalPlan) {
      setPlan(externalPlan);
      setRename(false);
      show();
    }
  }, [externalPlan]);
  const handledExternal = useRef(false);
  useEffect(() => {
    if (!externalAction || handledExternal.current) return;
    handledExternal.current = true;
    if (externalAction === "rename" && asset) {
      setFilename(fileName(asset.path));
      setRename(true);
      setPlan(null);
      show();
    } else if (externalAction === "move") void pickMove();
    else if (externalAction === "trash")
      void prepare({ kind: "trash_selection", selection });
    else if (externalAction === "relink") void relink();
  }, [externalAction]);
  const pending = useQuery({
    queryKey: queryKeys.operations(),
    queryFn: () => invoke("pending_operations"),
    refetchInterval: 5000,
  });
  function show() {
    if (!visible) returnFocus.current = document.activeElement as HTMLElement;
    setVisible(true);
    setError("");
  }
  async function prepare(request: OperationRequest) {
    setBusy(true);
    setError("");
    try {
      await preparePlan(request);
    } catch (e) {
      setError(String(e));
      onError(String(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: queryKeys.operations() });
    }
  }
  async function pickMove() {
    try {
      const path = await open({ directory: true, multiple: false });
      if (path && !Array.isArray(path))
        await prepare({ kind: "move_selection", selection, directory: path });
    } catch (e) {
      onError(String(e));
    }
  }
  async function relink() {
    if (!asset) return;
    try {
      const path = await open({
        multiple: false,
        filters: [
          {
            name: "対応ファイル",
            extensions: [
              "png",
              "apng",
              "pdf",
              "ico",
              "psd",
              "avif",
              "ttf",
              "otf",
              "mp3",
              "wav",
              "flac",
              "m4a",
              "ogg",
              "opus",
              "aac",
              "aif",
              "aiff",
              "wma",
              "jpg",
              "jpeg",
              "webp",
              "gif",
              "bmp",
              "tif",
              "tiff",
              "svg",
              "mp4",
              "m4v",
              "mov",
              "webm",
              "mkv",
              "avi",
              "wmv",
              "mpg",
              "mpeg",
              "flv",
            ],
          },
        ],
      });
      if (path && !Array.isArray(path))
        await prepare({ kind: "relink", asset_id: asset.id, path });
    } catch (e) {
      onError(String(e));
    }
  }
  async function close() {
    if (busy) return;
    try {
      if (plan?.state === "planned")
        await cancelPlan(plan.id);
      setVisible(false);
      setPlan(null);
      await qc.invalidateQueries({ queryKey: queryKeys.operations() });
    } catch (e) {
      setError(String(e));
    }
  }
  async function execute() {
    if (!plan) return;
    setBusy(true);
    setError("");
    try {
      const result = await executePlan(plan.id);
      setPlan(result);
      if (result.state === "completed") onCompleted?.(result);
      await qc.invalidateQueries({ queryKey: queryKeys.assets() });
      await qc.invalidateQueries({ queryKey: queryKeys.operations() });
      if (asset) {
        onChanged(await invoke("get_asset", { id: asset.id }));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="file-operations">
      <span className="eyebrow">元ファイル</span>
      <div className="file-buttons">
        <button
          disabled={!asset || count !== 1 || busy}
          onClick={() => renameAsset(asset!)}
          title="F2"
        >
          ファイル名を変更
        </button>
        <button disabled={!count || busy} onClick={pickMove}>
          移動…
        </button>
        <button
          disabled={!count || busy}
          onClick={() => prepare({ kind: "trash_selection", selection })}
        >
          Windows のごみ箱へ…
        </button>
        {asset?.missing && <button onClick={relink}>リンク先を再指定…</button>}
      </div>
      {pending.error && <p role="alert">{String(pending.error)}</p>}
      {pending.data && pending.data.length > 0 && (
        <details>
          <summary>未完了の操作 {pending.data.length} 件</summary>
          {pending.data.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                setPlan(p);
                setRename(false);
                show();
              }}
            >
              {names[p.kind]} · {states[p.state]}
            </button>
          ))}
        </details>
      )}
      <Dialog.Root
        open={visible}
        onOpenChange={(value) => {
          if (!value) void close();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="modal-overlay" />
          <Dialog.Content
            className="operation-dialog"
            onEscapeKeyDown={(e) => {
              if (busy) e.preventDefault();
            }}
            onInteractOutside={(e) => {
              if (busy) e.preventDefault();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              returnFocus.current?.focus();
            }}
          >
            <Dialog.Title>
              {rename
                ? "実ファイル名の変更"
                : plan
                  ? names[plan.kind]
                  : "元ファイルの操作"}
            </Dialog.Title>
            <Dialog.Description>
              {rename
                ? "表示名と実ファイル名は別々に管理されます。"
                : plan?.kind === "trash"
                  ? "元ファイルを Windows のごみ箱に移します。タグやメモは保持します。"
                  : plan?.kind === "relink"
                    ? "選択した画像を元の項目へ結び直します。原本は移動しません。"
                    : plan?.kind === "copy"
                      ? "移動先にコピーを作ります。内容を確認してから実行してください。"
                      : "元ファイルの場所が変わります。内容を確認してから実行してください。"}
            </Dialog.Description>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {rename ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (asset)
                    void prepare({
                      kind: "rename",
                      asset_id: asset.id,
                      filename,
                    });
                }}
              >
                <label>
                  ファイル名
                  <input
                    autoFocus
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    required
                  />
                </label>
                <button type="submit" disabled={busy}>
                  変更内容を確認
                </button>
              </form>
            ) : (
              plan && (
                <>
                  <p>
                    {plan.total} 件 · {states[plan.state]}
                  </p>
                  <div className="operation-items">
                    {plan.items.map((item) => (
                      <div key={item.asset_id}>
                        <strong>{states[item.state]}</strong>
                        <p>{item.source}</p>
                        {item.target && <p>→ {item.target}</p>}
                        {item.message && (
                          <p className="operation-message">{item.message}</p>
                        )}
                      </div>
                    ))}
                  </div>
                  {plan.total > plan.items.length && (
                    <p>
                      先頭 {plan.items.length} 件を表示しています。対象は合計{" "}
                      {plan.total} 件です。
                    </p>
                  )}
                  <div className="dialog-actions">
                    {!["completed", "cancelled", "executing"].includes(
                      plan.state,
                    ) && (
                      <button disabled={busy} onClick={execute}>
                        {busy
                          ? "処理中…"
                          : plan.kind === "trash"
                            ? "Windows のごみ箱へ移動する"
                            : "確認して実行する"}
                      </button>
                    )}
                    {plan.state === "needs_review" && (
                      <button
                        disabled={busy}
                        onClick={async () => {
                          try {
                            await cancelPlan(plan.id);
                            setPlan({ ...plan, state: "cancelled" });
                            await qc.invalidateQueries({
                              queryKey: queryKeys.operations(),
                            });
                          } catch (e) {
                            setError(String(e));
                          }
                        }}
                      >
                        残りの操作を中止
                      </button>
                    )}
                  </div>
                </>
              )
            )}
            <button
              className="dialog-close"
              disabled={busy}
              onClick={() => void close()}
            >
              {plan?.state === "completed" ? "閉じる" : "戻る"}
            </button>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
