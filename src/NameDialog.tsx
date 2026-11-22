import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";

export type NameRequest = {
  title: string;
  value: string;
  description: string;
  /** Label of the submit button (保存 by default). */
  action?: string;
  /** Selects the name without its extension, as Explorer does for files. */
  selectStem?: boolean;
  preserveWhitespace?: boolean;
  onCloseAutoFocus?: () => void;
  onError?: (message: string) => void;
  submit: (name: string) => Promise<void>;
};

/** Where the extension starts, or the end when there is none. */
export function stemEnd(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? dot : name.length;
}

export function NameDialog({
  request,
  onClose,
}: {
  request: NameRequest;
  onClose: () => void;
}) {
  const [value, setValue] = useState(request.value),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="operation-dialog context-name-dialog"
          // The field is in the portal only by now: focus it with the name
          // selected (without the extension for files).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const field = input.current;
            field?.focus();
            field?.setSelectionRange(
              0,
              request.selectStem
                ? stemEnd(request.value)
                : request.value.length,
            );
          }}
          onCloseAutoFocus={(e) => {
            if (!request.onCloseAutoFocus) return;
            e.preventDefault();
            request.onCloseAutoFocus();
          }}
        >
          <Dialog.Title>{request.title}</Dialog.Title>
          <Dialog.Description>{request.description}</Dialog.Description>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              void request
                .submit(request.preserveWhitespace ? value : value.trim())
                .then(onClose)
                .catch((e) => {
                  const message = String(e?.message ?? e);
                  setError(message);
                  request.onError?.(message);
                })
                .finally(() => setBusy(false));
            }}
          >
            <label>
              名前
              <input
                ref={input}
                aria-label="名前"
                value={value}
                disabled={busy}
                spellCheck={false}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <div className="context-dialog-actions">
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
              <button disabled={busy || !value.trim()}>
                {busy ? "保存中…" : (request.action ?? "保存")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
