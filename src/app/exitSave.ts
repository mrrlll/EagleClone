import { listen } from "@tauri-apps/api/event";
import { invoke } from "../ipc";
import { notifyError } from "./useNotifications";
import { prepareReaderClose, type ReaderHandle } from "../viewer/ReaderHandle";

const readers = new Map<React.RefObject<ReaderHandle | null>, number>();

let active: number | undefined;

export function isExitSavePending() {
  return active !== undefined;
}

export function registerExitReader(reader: React.RefObject<ReaderHandle | null>) {
  readers.set(reader, (readers.get(reader) ?? 0) + 1);
  return () => {
    const count = readers.get(reader) ?? 0;
    if (count > 1) readers.set(reader, count - 1);
    else readers.delete(reader);
  };
}

export async function listenForExitSave() {
  await listen<number>("exit-cancelled", ({ payload }) => {
    if (active === payload) {
      active = undefined;
      document.body.inert = false;
    }
  });
  await listen("exit-save-failed", () =>
    notifyError("保存を完了できなかったため終了を中止しました。"),
  );
  await listen<number>("flush-before-exit", async ({ payload }) => {
    active = payload;
    document.body.inert = true;
    const saved = await prepareReaderClose([...readers.keys()].map(({ current }) => current));
    if (active === payload) await invoke("confirm_exit_save", { token: payload, saved });
  });
}
