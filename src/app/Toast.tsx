import { useEffect } from "react";
import {
  dismissToast,
  useNotifications,
  type ToastMessage,
} from "./useNotifications";

function Toast({ toast }: { toast: ToastMessage }) {
  const { id, kind, action, detail } = toast;
  useEffect(() => {
    if (kind === "error") return;
    const timer = setTimeout(() => dismissToast(id), action ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [id, kind, action]);
  return (
    <div
      className="toast"
      data-kind={kind}
      role={kind === "error" ? "alert" : "status"}
    >
      <span>{toast.text}</span>
      {detail && (
        <details>
          <summary>詳しく</summary>
          <p>{detail}</p>
        </details>
      )}
      {action && (
        <button
          onClick={() => {
            action.run();
            dismissToast(id);
          }}
        >
          {action.label}
        </button>
      )}
      <button aria-label="通知を閉じる" onClick={() => dismissToast(id)}>
        ×
      </button>
    </div>
  );
}

export function ToastStack() {
  const messages = useNotifications((state) => state.messages);
  return (
    <div className="toast-stack">
      {messages.map((toast) => (
        <Toast key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
