import { create } from "zustand";

export interface ToastMessage {
  id: number;
  text: string;
  kind: "info" | "success" | "error";
  detail?: string;
  action?: { label: string; run: () => void };
}

export const useNotifications = create<{ messages: ToastMessage[] }>(() => ({
  messages: [],
}));

let nextId = 0;
function push(message: Omit<ToastMessage, "id">) {
  useNotifications.setState(({ messages }) => {
    if (
      message.kind === "error" &&
      messages.some(
        (existing) =>
          existing.kind === "error" &&
          existing.text === message.text &&
          existing.detail === message.detail,
      )
    )
      return { messages };
    const pending = [...messages];
    if (pending.length === 3) {
      const ordinary = pending.findIndex(
        (toast) => toast.kind !== "error" && !toast.action,
      );
      if (ordinary >= 0) pending.splice(ordinary, 1);
      else if (message.kind === "info" && !message.action) return { messages };
      else pending.shift();
    }
    return { messages: [...pending, { ...message, id: ++nextId }] };
  });
}

export function dismissToast(id: number) {
  useNotifications.setState(({ messages }) => ({
    messages: messages.filter((message) => message.id !== id),
  }));
}

export function notify(text: string, action?: ToastMessage["action"]) {
  push({ text, kind: action ? "success" : "info", action });
}

export function notifySuccess(text: string) {
  push({ text, kind: "success" });
}

export function notifyError(
  detail: string,
  text = "操作を完了できませんでした",
) {
  if (detail) push({ text, kind: "error", detail });
}
