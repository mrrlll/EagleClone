import { beforeEach, expect, it, vi } from "vitest";
import { rememberUndo, undoLibrary, useLibraryUndo } from "./libraryUndo";
import { notify, useNotifications } from "./useNotifications";

beforeEach(() => {
  useLibraryUndo.setState({ actions: [], busy: false });
  useNotifications.setState({ messages: [] });
});
it("keeps undo available when unrelated notices arrive and limits the visible queue", async () => {
  const restore = vi.fn(async () => {});
  rememberUndo("ゴミ箱へ", "trash", restore);
  for (let i = 0; i < 5; i++) notify(String(i));
  const messages = useNotifications.getState().messages;
  expect(messages).toHaveLength(3);
  expect(messages[0].action?.label).toBe("元に戻す");
  undoLibrary("trash");
  await vi.waitFor(() =>
    expect(useLibraryUndo.getState().actions).toHaveLength(0),
  );
  expect(restore).toHaveBeenCalledOnce();
});
