import { useEffect } from "react";

export interface ToastMessage {
  /** Changes for every new message, so the timer restarts. */
  id: number;
  text: string;
  /** An optional follow-up such as 「元に戻す」. */
  action?: { label: string; run: () => void };
}

/** A short notice at the bottom of the list that clears itself. */
export function Toast({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: () => void;
}) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, toast.action ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [toast.id, onDismiss, toast.action]);
  return (
    <div className="toast" role="status">
      <span>{toast.text}</span>
      {toast.action && (
        <button
          onClick={() => {
            toast.action!.run();
            onDismiss();
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
