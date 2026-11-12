import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";

export interface ConfirmRequest {
  title: string;
  message: string;
  /** Label of the button that carries out the action. */
  action: string;
  run: () => Promise<unknown>;
}

/**
 * Asks before an action that cannot be undone. Laid out like Eagle's
 * confirmation (docs/reference/eagle-trash-empty-confirm.png): a warning mark,
 * the question, then キャンセル and the blue action button. Errors stay here.
 */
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
        <Dialog.Content className="confirm-dialog">
          <span className="confirm-mark" aria-hidden="true">
            !
          </span>
          <div className="confirm-body">
            <Dialog.Title>{request.title}</Dialog.Title>
            <Dialog.Description>{request.message}</Dialog.Description>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="confirm-actions">
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
              <button
                type="submit"
                className="primary"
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
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
