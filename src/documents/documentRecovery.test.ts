import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ask } from "@tauri-apps/plugin-dialog";
import { afterEach, expect, it, vi } from "vitest";
import { NativeError } from "../ipc";
import { prepareReaderClose } from "../viewer/ReaderHandle";
import { createAutosave } from "./autosave";
import { confirmDiscardDocumentDraft } from "./documentRecovery";
import { editorExtensions, readOnlyDocument } from "./editor";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
const confirm = vi.mocked(ask);
afterEach(() => confirm.mockReset());

it.each(["saved", "draft"])("keeps %s text selectable and rejects changes after the replacement lock", (body) => {
  const lock = new Compartment();
  const editor = EditorState.create({
    doc: body,
    selection: { anchor: 1, head: 3 },
    extensions: [lock.of([]), editorExtensions({
      format: "json",
      readOnly: false,
      onChange: vi.fn(),
      links: { openLink: vi.fn(), openAsset: vi.fn(), resolve: vi.fn() },
    })],
  });
  const readOnly = editor.update({ effects: lock.reconfigure(readOnlyDocument) }).state;
  expect(readOnly.readOnly).toBe(true);
  expect(readOnly.facet(EditorView.editable)).toBe(false);
  expect(readOnly.selection.eq(editor.selection)).toBe(true);
  const paste = readOnly.update({
    changes: { from: 1, to: 3, insert: "pasted" },
    userEvent: "input.paste",
  }).state;
  const format = paste.update({ changes: { from: 0, to: paste.doc.length, insert: "{}" } }).state;
  expect(format.doc.toString()).toBe(body);
  const selected = format.update({ selection: { anchor: 0, head: body.length } }).state;
  expect(selected.sliceDoc(selected.selection.main.from, selected.selection.main.to)).toBe(body);
});

function unsavedDraft() {
  const save = vi.fn(async () => {
    throw new NativeError({ code: "source_replaced", message: "差し替え" });
  });
  const autosave = createAutosave({
    save,
    delay: () => 1000,
    onState: vi.fn(),
    onError: vi.fn(),
  });
  autosave.changed();
  return { autosave, save };
}

it("requires explicit consent before a replaced draft can pass the close and shutdown save gate", async () => {
  const { autosave, save } = unsavedDraft();
  const reader = { flush: autosave.flush };
  const group = [reader, { flush: () => true }];
  expect(await prepareReaderClose(group)).toBe(false);
  expect(confirm).not.toHaveBeenCalled();

  const discard = () => confirmDiscardDocumentDraft("old.json", () => !autosave.isClean(), autosave.reset);
  confirm.mockResolvedValueOnce(false);
  await discard();
  expect(autosave.isClean()).toBe(false);
  expect(await prepareReaderClose(group)).toBe(false);

  confirm.mockRejectedValueOnce(Error("dialog unavailable"));
  await expect(discard()).rejects.toThrow("dialog unavailable");
  expect(await prepareReaderClose(group)).toBe(false);

  confirm.mockResolvedValueOnce(true);
  const callsBefore = save.mock.calls.length;
  await discard();
  expect(autosave.isClean()).toBe(true);
  expect(await prepareReaderClose(group)).toBe(true);
  expect(save).toHaveBeenCalledTimes(callsBefore);
});

it("discards only the confirmed draft and ignores consent after its editor has gone", async () => {
  const first = unsavedDraft().autosave;
  const second = unsavedDraft().autosave;
  await first.flush();
  await second.flush();
  let editorOpen = true;
  confirm.mockImplementationOnce(async () => {
    editorOpen = false;
    return true;
  });
  await confirmDiscardDocumentDraft("old.json", () => editorOpen, first.reset);
  expect(first.isClean()).toBe(false);

  confirm.mockResolvedValueOnce(true);
  await confirmDiscardDocumentDraft("old.json", () => !first.isClean(), first.reset);
  expect(first.isClean()).toBe(true);
  expect(second.isClean()).toBe(false);
  expect(await prepareReaderClose([first, second])).toBe(false);
});
