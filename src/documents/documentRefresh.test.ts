import { history, undoDepth } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { createDocumentRefresh } from "./documentRefresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((answer) => { resolve = answer; });
  return { promise, resolve };
}

it("picks up the new file on activation after another tab was visible", async () => {
  const file = { revision: "disk-update", text: "external edit" };
  let active = false;
  const read = vi.fn(async () => file);
  const replace = vi.fn();
  const refresh = createDocumentRefresh({
    current: () => active ? { revision: "initial", generation: 0 } : null,
    read,
    replace,
    onError: vi.fn(),
  });

  await refresh.check();
  expect(read).not.toHaveBeenCalled();
  active = true;
  await refresh.check();
  expect(replace).toHaveBeenCalledExactlyOnceWith(file);
});

it("keeps the editor, selection and Undo when the revision matches", async () => {
  const initial = EditorState.create({ doc: "first", extensions: [history()] });
  const edited = initial.update({
    changes: { from: 5, insert: " second" },
    selection: { anchor: 6, head: 12 },
  }).state;
  let editor = edited;
  const refresh = createDocumentRefresh({
    current: () => ({ revision: "saved", generation: 1 }),
    read: async () => ({ revision: "saved", text: "first second" }),
    replace: (file) => { editor = EditorState.create({ doc: file.text }); },
    onError: vi.fn(),
  });

  await refresh.check();
  expect(editor).toBe(edited);
  expect(editor.selection.main.from).toBe(6);
  expect(editor.selection.main.to).toBe(12);
  expect(undoDepth(editor)).toBe(1);
});

it.each(["dirty", "saving", "restoring"])("ignores external updates while %s", async (busyState) => {
  const response = deferred<{ revision: string }>();
  let mode: string = "clean";
  const replace = vi.fn();
  const read = vi.fn(() => response.promise);
  const refresh = createDocumentRefresh({
    current: () => mode === "clean" ? { revision: "initial", generation: 0 } : null,
    read,
    replace,
    onError: vi.fn(),
  });

  const pending = refresh.check();
  mode = busyState;
  response.resolve({ revision: "external" });
  await pending;
  await refresh.check();
  expect(read).toHaveBeenCalledOnce();
  expect(replace).not.toHaveBeenCalled();
});

it("drops out-of-order reads and responses from a deactivated reader", async () => {
  const first = deferred<{ revision: string }>();
  const second = deferred<{ revision: string }>();
  const third = deferred<{ revision: string }>();
  const replace = vi.fn();
  const refresh = createDocumentRefresh({
    current: () => ({ revision: "initial", generation: 0 }),
    read: vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise),
    replace,
    onError: vi.fn(),
  });

  const oldest = refresh.check();
  const latest = refresh.check();
  second.resolve({ revision: "latest" });
  await latest;
  first.resolve({ revision: "stale" });
  await oldest;
  const left = refresh.check();
  refresh.cancel();
  third.resolve({ revision: "while-away" });
  await left;
  expect(replace).toHaveBeenCalledExactlyOnceWith({ revision: "latest" });
});

it("drops a read started before a local edit or recovery even if clean again", async () => {
  const response = deferred<{ revision: string }>();
  let generation = 0;
  const replace = vi.fn();
  const refresh = createDocumentRefresh({
    current: () => ({ revision: "initial", generation }),
    read: () => response.promise,
    replace,
    onError: vi.fn(),
  });

  const pending = refresh.check();
  generation++;
  response.resolve({ revision: "external" });
  await pending;
  expect(replace).not.toHaveBeenCalled();
});
