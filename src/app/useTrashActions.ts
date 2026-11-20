import type { QueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import type { Selection } from "../generated/Selection";
import type { ConfirmRequest } from "./ConfirmDialog";
import type { ToastMessage } from "./Toast";

export function useTrashActions({
  qc,
  clearSelection,
  notify,
  setError,
  setConfirm,
}: {
  qc: QueryClient;
  clearSelection: () => void;
  notify: (text: string, action?: ToastMessage["action"]) => void;
  setError: (message: string) => void;
  setConfirm: (request: ConfirmRequest) => void;
}) {
  /** Trash, restore or permanently remove files, then report the result. */
  async function trashAction(
    action: "trash" | "restore" | "purge",
    target: Selection,
  ) {
    const done = async () => {
      clearSelection();
      await qc.invalidateQueries();
    };
    const restore = async (selection: Selection) => {
      const changed = await invoke("restore_selection", { selection });
      await done();
      notify(`${changed.toLocaleString()} 件を元に戻しました`);
    };
    if (action === "trash")
      return invoke("trash_selection", { selection: target })
        .then(async (moved) => {
          await done();
          if (moved.length)
            notify(
              `${moved.length.toLocaleString()} 件をゴミ箱に移動しました`,
              {
                label: "元に戻す",
                // Exactly the files this action moved, never a re-run query.
                run: () =>
                  void restore({ kind: "ids", ids: moved }).catch((e) =>
                    setError(String(e)),
                  ),
              },
            );
        })
        .catch((e) => setError(String(e)));
    if (action === "restore")
      return restore(target).catch((e) => setError(String(e)));
    setConfirm({
      title: "完全に削除",
      message:
        "選択したアイテムは復元できなくなります。このまま削除しますか？元ファイルは削除されず、同じ場所を再走査しても再登録されません。",
      action: "完全に削除",
      run: async () => {
        const changed = await invoke("purge_selection", { selection: target });
        await done();
        notify(`${changed.toLocaleString()} 件をライブラリから削除しました`);
      },
    });
  }
  return trashAction;
}
