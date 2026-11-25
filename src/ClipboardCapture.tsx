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
import { invoke } from "./ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ClipboardDraft } from "./generated/ClipboardDraft";
import type { SavedCapture } from "./generated/SavedCapture";
import type { CaptureRecovery } from "./generated/CaptureRecovery";
import type { PendingCapture } from "./generated/PendingCapture";

function CaptureRecord({
  record,
  busy,
  perform,
}: {
  record: PendingCapture;
  busy: boolean;
  perform: (
    key: string,
    forget: boolean,
    confirmLegacy: boolean,
  ) => Promise<void>;
}) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <article className="capture-record">
      <strong className="capture-url">
        {record.destination || `読めない収集記録: ${record.key}`}
      </strong>
      {record.staging_path && (
        <small className="capture-url">
          保持中の一時画像: {record.staging_path}
        </small>
      )}
      {record.error && <p role="alert">{record.error}</p>}
      {record.confirm_legacy && (
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          旧形式の記録です。この保存先に画像を作成することを確認しました
        </label>
      )}
      <div className="collection-actions">
        <button
          disabled={
            busy ||
            (record.confirm_legacy && !confirmed) ||
            record.destination === null
          }
          onClick={() => void perform(record.key, false, confirmed)}
        >
          この取り込みを再試行
        </button>
        <button
          disabled={busy}
          onClick={() => void perform(record.key, true, false)}
        >
          予定を解除（画像は保持）
        </button>
      </div>
      <small>予定の解除では、保存済みの画像と一時画像を削除しません。</small>
    </article>
  );
}

export const clipboardCaptureLabel = "画像を貼り付け";

export function ClipboardCapture({ ref }: { ref?: Ref<() => void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ClipboardDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const current = useRef<string | null>(null);
  const query = useQueryClient();
  const pending = useQuery({
    queryKey: queryKeys.capturePending(),
    queryFn: () => invoke("pending_capture_records"),
    enabled: open,
    refetchInterval: open ? 3000 : false,
  });
  const refresh = async () => {
    for (const key of [queryKeys.assets(), queryKeys.folders(), queryKeys.tags()])
      await query.invalidateQueries({ queryKey: key });
    await query.invalidateQueries({ queryKey: queryKeys.capturePending() });
  };
  async function perform(key: string, forget: boolean, confirmLegacy: boolean) {
    setBusy(true);
    setMessage("");
    try {
      if (forget) {
        await invoke("forget_capture_record", { key });
        setMessage(
          "取り込み予定を解除しました。画像ファイルは保持しています。",
        );
      } else {
        const saved = await invoke("retry_capture_record", {
          key,
          confirmLegacy,
        });
        setMessage(`取り込みを完了しました。\n${saved.path}`);
      }
      await refresh();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
      await query.invalidateQueries({ queryKey: queryKeys.capturePending() });
    }
  }
  useEffect(
    () => () => {
      if (current.current)
        void invoke("discard_clipboard_capture", { id: current.current }).catch(
          () => {},
        );
    },
    [],
  );
  function close(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (!next && current.current) {
      void invoke("discard_clipboard_capture", { id: current.current }).catch(
        () => {},
      );
      current.current = null;
      setDraft(null);
    }
  }
  async function prepare() {
    setBusy(true);
    setMessage("");
    setDraft(null);
    current.current = null;
    try {
      const next = await invoke("prepare_clipboard_capture");
      current.current = next.id;
      setDraft(next);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
      await query.invalidateQueries({ queryKey: queryKeys.capturePending() });
    }
  }
  async function store() {
    if (!draft) return;
    setBusy(true);
    setMessage("");
    try {
      const path = await invoke("choose_capture_destination", {
        filename: `clipboard-${new Date().toISOString().replace(/[:.]/g, "-")}.png`,
      });
      if (!path) return;
      const saved = await invoke("save_clipboard_capture", {
        id: draft.id,
        path,
      });
      current.current = null;
      setDraft(null);
      setMessage(`保存して参照登録しました。\n${saved.path}`);
      await refresh();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
      await query.invalidateQueries({ queryKey: queryKeys.capturePending() });
    }
  }
  async function recover() {
    setBusy(true);
    setMessage("");
    try {
      const report = await invoke("recover_capture_imports");
      setMessage(
        `${report.paths.length} 件の登録を復旧しました。${report.warnings.length ? "\n" + report.warnings.join("\n") : ""}`,
      );
      await refresh();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function start() {
    setOpen(true);
    setMessage("");
    void prepare();
  }
  useImperativeHandle(ref, () => start);
  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Trigger asChild>
        <button type="button" role="menuitem" onClick={start}>
          <Icon name="copy" />
          {clipboardCaptureLabel}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="operation-dialog clipboard-dialog"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <Dialog.Title>クリップボードから画像を収集</Dialog.Title>
          <Dialog.Description>
            コピーした画像をPNGとして新しく保存し、その場所で参照登録します。画像を読み取った後に保存先を選べます。既存ファイルは上書きしません。
          </Dialog.Description>
          {busy && <p role="status">処理しています…</p>}
          {draft && (
            <p>
              {draft.width.toLocaleString()} × {draft.height.toLocaleString()}{" "}
              px · PNG {(draft.bytes / 1024 / 1024).toFixed(1)} MiB
              <span className="capture-draft-note">
                読み取り済みの画像は5分間保持します。
              </span>
            </p>
          )}
          {message && (
            <p role="status" className="capture-message">
              {message}
            </p>
          )}
          <div className="collection-actions">
            <button disabled={busy || !draft} onClick={() => void store()}>
              PNGの保存先を選ぶ
            </button>
            <button disabled={busy} onClick={() => void prepare()}>
              クリップボードを読み直す
            </button>
          </div>
          <details>
            <summary>取り込みの復旧（{pending.data?.length ?? 0} 件）</summary>
            <p>
              保存と登録の途中で終了した場合は、起動時に再開します。登録が未完了の場合はここから再試行できます。
            </p>
            <button disabled={busy} onClick={() => void recover()}>
              未完了の取り込みを再試行
            </button>
            {pending.error && <p role="alert">{String(pending.error)}</p>}
            {pending.data?.map((record) => (
              <CaptureRecord
                key={record.key}
                record={record}
                busy={busy}
                perform={perform}
              />
            ))}
            {pending.data?.length === 0 && <p>未完了の収集はありません。</p>}
          </details>
          <Dialog.Close asChild>
            <button disabled={busy}>閉じる</button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
