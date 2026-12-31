import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { ContextMenu } from "../ui/ContextMenu";
import type { Selection } from "../generated/Selection";
import type { ConfirmRequest } from "./ConfirmDialog";
import { undoLibrary, useLibraryUndo } from "./libraryUndo";
import { notify, notifyError as setError } from "./useNotifications";

/** Every file in the trash, for 「すべての項目を復元」. */
const wholeTrash: Selection = {
  kind: "query",
  request: {
    filter: { kind: "all", rules: [{ kind: "trash" }] },
    sort: "name",
    descending: false,
    offset: 0,
    seed: 0,
  },
  ranges: null,
  excluded: [],
  included: [],
};

/** The sidebar ゴミ箱 row's right-click menu, as in Eagle. */
export function TrashMenu({
  x,
  y,
  onClose,
  onConfirm,
  clearSelection,
  onOpenInTab,
}: {
  x: number;
  y: number;
  onClose: () => void;
  onConfirm: (request: ConfirmRequest) => void;
  clearSelection: () => void;
  onOpenInTab?: () => void;
}) {
  const qc = useQueryClient();
  const hasTrashUndo = useLibraryUndo((state) =>
    state.actions.some((item) => item.kind === "trash"),
  );
  return (
    <ContextMenu
      x={x}
      y={y}
      title="ゴミ箱"
      onClose={onClose}
      onError={setError}
      groups={[
        ...(onOpenInTab ? [[{
          id: "open-trash-tab",
          label: "新しい一覧タブで開く",
          run: onOpenInTab,
        }]] : []),
        [
          {
            id: "empty-trash",
            label: "ゴミ箱を空にする",
            icon: "trash",
            run: () =>
              onConfirm({
                title: "ゴミ箱を空にする",
                message:
                  "これらのアイテムを復元することはできなくなります。このままゴミ箱を空にしますか？元ファイルは削除されず、同じ場所を再走査しても再登録されません。",
                action: "ゴミ箱を空にする",
                run: async () => {
                  const changed = await invoke("empty_trash");
                  clearSelection();
                  await qc.invalidateQueries();
                  notify(
                    changed
                      ? `${changed.toLocaleString()} 件をライブラリから削除しました`
                      : "ゴミ箱は空です",
                  );
                },
              }),
          },
          {
            id: "restore-last",
            label: "直前にゴミ箱へ移した項目を復元",
            disabled: !hasTrashUndo,
            run: () => undoLibrary("trash"),
          },
          {
            id: "restore-all",
            label: "すべての項目を復元",
            icon: "back",
            run: () =>
              void invoke("restore_selection", { selection: wholeTrash })
                .then(async (changed) => {
                  clearSelection();
                  await qc.invalidateQueries();
                  notify(
                    changed
                      ? `${changed.toLocaleString()} 件を元に戻しました`
                      : "ゴミ箱は空です",
                  );
                })
                .catch((e) => setError(String(e))),
          },
        ],
      ]}
    />
  );
}
