import { useCallback, useState } from "react";
import type { ToastMessage } from "./Toast";

export function useNotifications() {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const notify = (text: string, action?: ToastMessage["action"]) =>
    setToast({ id: Date.now(), text, action });
  return { toast, setToast, dismissToast, notify };
}
