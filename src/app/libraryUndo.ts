import { create } from "zustand";
import { notify, notifyError } from "./useNotifications";

type UndoAction = {
  kind: "trash" | "rating" | "tag" | "paste";
  run: () => Promise<void>;
};
export const useLibraryUndo = create<{ actions: UndoAction[]; busy: boolean }>(
  () => ({ actions: [], busy: false }),
);

async function undo(action: UndoAction) {
  const { actions, busy } = useLibraryUndo.getState();
  if (busy || !actions.includes(action)) return;
  useLibraryUndo.setState({ busy: true });
  try {
    await action.run();
    useLibraryUndo.setState(({ actions }) => ({
      actions: actions.filter((item) => item !== action),
    }));
  } catch (error) {
    notifyError(String(error), "操作を元に戻せませんでした");
  } finally {
    useLibraryUndo.setState({ busy: false });
  }
}

export function rememberUndo(
  text: string,
  kind: UndoAction["kind"],
  run: UndoAction["run"],
) {
  const action = { kind, run };
  useLibraryUndo.setState(({ actions }) => ({
    actions: [...actions.slice(-19), action],
  }));
  notify(text, { label: "元に戻す", run: () => void undo(action) });
}

export function undoLibrary(kind?: UndoAction["kind"]) {
  const action = [...useLibraryUndo.getState().actions]
    .reverse()
    .find((item) => !kind || item.kind === kind);
  if (action) void undo(action);
}
