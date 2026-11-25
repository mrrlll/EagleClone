import { stemEnd } from "../paths";
import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AppDialog, FieldError, useSubmit } from "./AppDialog";

export type NameRequest = {
  title: string;
  value: string;
  description: string;
  /** Label of the submit button (保存 by default). */
  action?: string;
  /** Selects the name without its extension, as Explorer does for files. */
  selectStem?: boolean;
  preserveWhitespace?: boolean;
  submit: (name: string) => Promise<void>;
};

export function NameDialog({
  request,
  onClose,
}: {
  request: NameRequest;
  onClose: () => void;
}) {
  const [value, setValue] = useState(request.value);
  const { busy, error, run } = useSubmit();
  const input = useRef<HTMLInputElement>(null);
  return (
    <AppDialog
      onClose={onClose}
      busy={busy}
      className="operation-dialog context-name-dialog"
      // The field is in the portal only by now: focus it with the name
      // selected (without the extension for files).
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        const field = input.current;
        field?.focus();
        field?.setSelectionRange(
          0,
          request.selectStem ? stemEnd(request.value) : request.value.length,
        );
      }}
    >
      <Dialog.Title>{request.title}</Dialog.Title>
      <Dialog.Description>{request.description}</Dialog.Description>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            async () => {
              await request.submit(
                request.preserveWhitespace ? value : value.trim(),
              );
              onClose();
            },
            (e) => String((e as Error)?.message ?? e),
          );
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
        <FieldError message={error} className={null} />
        <div className="context-dialog-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button disabled={busy || !value.trim()}>
            {busy ? "保存中…" : (request.action ?? "保存")}
          </button>
        </div>
      </form>
    </AppDialog>
  );
}
