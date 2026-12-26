import { listen } from "@tauri-apps/api/event";
import { invoke } from "../ipc";
import { notifyError } from "./useNotifications";
import type { ReaderHandle } from "../viewer/ReaderHandle";

const readers = new Set<React.RefObject<ReaderHandle | null>>();

export function registerExitReader(
  reader: React.RefObject<ReaderHandle | null>,
) {
  readers.add(reader);
  return () => {
    readers.delete(reader);
  };
}

export async function listenForExitSave() {
  let active: number | undefined;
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
    const results = await Promise.allSettled(
      [...readers].map(
        async ({ current }) => !current || (await current.flush()),
      ),
    );
    if (active === payload) {
      await invoke("confirm_exit_save", {
        token: payload,
        saved: results.every(
          (result) => result.status === "fulfilled" && result.value,
        ),
      });
    }
  });
}
