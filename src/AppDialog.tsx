import { useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";

type Props = Dialog.DialogContentProps & {
  /** Controlled dialogs pass their state; the rest are open while mounted. */
  open?: boolean;
  onClose: () => void;
  /** Called when the trigger opens the dialog. */
  onOpen?: () => void;
  /** While busy, the dialog neither opens nor closes (Esc, clicks outside). */
  busy?: boolean;
  overlayClassName?: string;
  /** Rendered as the dialog's `Dialog.Trigger` (outside the portal). */
  trigger?: ReactNode;
};

/**
 * The frame shared by the app's modal dialogs: the overlay, the content in a
 * portal, and closing on Esc or a click outside unless an action is running.
 */
export function AppDialog({
  open = true,
  onClose,
  onOpen,
  busy = false,
  overlayClassName = "modal-overlay",
  trigger,
  onEscapeKeyDown,
  children,
  ...content
}: Props) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) onOpen?.();
        else onClose();
      }}
    >
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className={overlayClassName} />
        <Dialog.Content
          {...content}
          onEscapeKeyDown={(event) => {
            onEscapeKeyDown?.(event);
            if (busy) event.preventDefault();
          }}
        >
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** An error under a form or action; renders nothing without a message. */
export function FieldError({
  message,
  className = "error",
}: {
  message: ReactNode;
  /** `null` leaves the paragraph without a class. */
  className?: string | null;
}) {
  if (!message) return null;
  return (
    <p role="alert" className={className ?? undefined}>
      {message}
    </p>
  );
}

/** `busy` and `error` for a dialog's action; errors stay in the dialog. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(
    task: () => Promise<unknown>,
    describe: (error: unknown) => string = String,
  ) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}
