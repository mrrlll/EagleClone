import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";

export interface ConfirmRequest {
  title: string;
  message: string;
  /** Label of the button that carries out the action. */
  action: string;
  danger?: boolean;
  run: () => Promise<unknown>;
}

/** Asks before an action that cannot be undone. Errors stay in the dialog. */
export function ConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmRequest;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog confirm-dialog">
          <Dialog.Title>{request.title}</Dialog.Title>
          <Dialog.Description>{request.message}</Dialog.Description>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="submit"
              className={request.danger ? "danger" : undefined}
              disabled={busy}
              autoFocus
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await request.run();
                  onClose();
                } catch (e) {
                  setError(String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "処理中…" : request.action}
            </button>
            <button type="button" disabled={busy} onClick={onClose}>
              キャンセル
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
