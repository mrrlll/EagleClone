import { afterEach, describe, expect, it, vi } from "vitest";
import { captureReaderFocus, restoreReaderFocus } from "./readerFocus";

function reader() {
  class Focusable {
    isConnected = true;
    inert = false;
    constructor(private readonly panel: object) {}
    closest(selector: string) {
      if (selector.includes("legacy-reader-dock")) return this.panel;
      if (selector.includes("[inert]")) return this.inert ? this.panel : null;
      return null;
    }
    focus = vi.fn();
  }
  vi.stubGlobal("HTMLElement", Focusable);
  const panel = { contains: vi.fn(() => true) };
  const editor = new Focusable(panel);
  const body = new Focusable({});
  const view = {
    activeElement: editor,
    body,
    documentElement: new Focusable({}),
    querySelector: vi.fn(() => null),
  };
  const document = view as unknown as Document;
  const focus = captureReaderFocus(document)!;
  return { document, view, editor, panel, focus, other: new Focusable({}) };
}

afterEach(() => vi.unstubAllGlobals());

describe("reader focus after a save prompt", () => {
  it("returns to the same editor only after its panel is interactive again", () => {
    const { document, view, editor, focus } = reader();
    view.activeElement = view.body;
    editor.inert = true;
    restoreReaderFocus(document, focus);
    expect(editor.focus).not.toHaveBeenCalled();
    editor.inert = false;
    restoreReaderFocus(document, focus);
    expect(editor.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it("leaves a later focus selection in place", () => {
    const { document, view, editor, focus, other } = reader();
    view.activeElement = other;
    restoreReaderFocus(document, focus);
    expect(editor.focus).not.toHaveBeenCalled();
  });

  it("does not revive an editor after its tab or reader was closed", () => {
    const { document, view, editor, focus, panel } = reader();
    view.activeElement = view.body;
    panel.contains.mockReturnValue(false);
    restoreReaderFocus(document, focus);
    expect(editor.focus).not.toHaveBeenCalled();
    panel.contains.mockReturnValue(true);
    editor.isConnected = false;
    restoreReaderFocus(document, focus);
    expect(editor.focus).not.toHaveBeenCalled();
  });
});
