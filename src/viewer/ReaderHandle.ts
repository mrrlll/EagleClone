import { ask } from "@tauri-apps/plugin-dialog";
import { notifyError } from "../app/useNotifications";

export type ReaderHandle = {
  flush: () => boolean | Promise<boolean>;
  escape?: () => boolean;
  /** Excel edits live in the session until the workbook is closed. */
  hasUnsavedTrial?: () => boolean;
};

/** Prepare every target before removing any from the UI. */
export async function prepareReaderClose(
  handles: readonly (ReaderHandle | null)[],
  confirmDiscard = (count: number) =>
    ask(`${count} 冊の Excel ファイルに試算結果があります。試算を破棄しますか？`, {
      title: "Excel の試算を破棄",
      kind: "warning",
      okLabel: "破棄",
      cancelLabel: "キャンセル",
    }),
): Promise<boolean> {
  const readers = [...new Set(handles.filter((handle) => handle !== null))];
  const results = await Promise.allSettled(readers.map(async (reader) => reader.flush()));
  if (results.some((result) => result.status === "rejected" || !result.value)) {
    for (const result of results) {
      if (result.status === "rejected") notifyError(String(result.reason));
    }
    return false;
  }
  const trials = readers.filter((reader) => reader.hasUnsavedTrial?.()).length;
  try {
    return trials === 0 || await confirmDiscard(trials);
  } catch (error) {
    notifyError(String(error));
    return false;
  }
}
