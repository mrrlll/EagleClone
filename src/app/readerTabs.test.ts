import { describe, expect, it, vi } from "vitest";
import { readerTabPointerDestination, readerTabPointerMoved } from "./readerTabPointer";
import {
  addedReaderTabs,
  confirmReaderTabCount,
  emptyReaderTabs,
  matchingReaderTab,
  movedReaderTab,
  nextReaderTab,
  readReaderTabs,
  readerTabShortcut,
  storedReaderTabs,
  uniqueNewReaderTabs,
  withoutReaderTabs,
  type ReaderTab,
  type ReaderOrigin,
} from "./readerTabs";

const tab = (key: string, fileId: string, path = `C:\\library\\${key}\\study.txt`): ReaderTab => ({
  key, fileId, path, name: "study.txt", kind: "document",
});

describe("file tabs", () => {
  it("keeps distinct same-name files in selection order and reuses file IDs", () => {
    const first = tab("first", "registered-one");
    const second = tab("second", "external-two");
    const state = addedReaderTabs(emptyReaderTabs, [first, second]);
    const renamed = tab("another-key", first.fileId, "C:\\library\\renamed.txt");
    const next = addedReaderTabs(state, [renamed]);
    expect(next.tabs).toEqual([first, second]);
    expect(next.active).toBe("first");
  });

  it("keeps a changed file and its previous reference separate", () => {
    const previous = { ...tab("old", "external-old"), error: "差し替え" };
    const replacement = tab("new", "external-new", previous.path);
    const state = addedReaderTabs(emptyReaderTabs, [previous, replacement]);
    expect(state.tabs).toEqual([previous, replacement]);
    expect(state.active).toBe("new");
  });

  it("keeps registered tabs with the same catalog ID and different physical identities separate", () => {
    const old = { ...tab("old", "id"), identity: "old-file" };
    const replacement = { ...tab("new", "id", old.path), identity: "new-file" };
    const opened = addedReaderTabs({ tabs: [old], active: old.key }, [replacement]);
    expect(readReaderTabs(storedReaderTabs(opened)).tabs).toEqual([old, replacement]);
  });

  it("reuses the old tab and identity only after verifying a move", async () => {
    const old = { ...tab("editor", "doc"), identity: "volume-a" };
    const current = { ...tab("other", "doc"), identity: "volume-b" };
    const existing = readReaderTabs(storedReaderTabs({ tabs: [old], active: old.key }));
    const verified = vi.fn(async () => true);
    const matched = await matchingReaderTab(existing.tabs, current, verified);
    expect(verified).toHaveBeenCalledWith("doc", "volume-a", "volume-b");
    expect(matched).toMatchObject({ key: "editor", identity: "volume-a" });
    expect(addedReaderTabs(existing, [matched!]).tabs).toHaveLength(1);
    expect(await matchingReaderTab(existing.tabs, current, async () => false)).toBeUndefined();
  });

  it("follows the sending list through an existing tab while preserving its mounted file", () => {
    const origin: ReaderOrigin = {
      paneId: "primary",
      request: { filter: { kind: "used" }, sort: "used", offset: 0, descending: true, seed: 0 },
      order: ["a", "b", "c"],
    };
    const asset = { id: "b", name: "b.png", kind: "image" } as NonNullable<ReaderTab["asset"]>;
    const existing = { ...tab("mounted-b", "b"), asset, origin: { ...origin, order: ["b", "d"] } };
    const from = { tabs: [tab("a", "a"), existing], active: "a" };
    const navigated = addedReaderTabs(from, [{ ...existing, origin }], true);
    const chosen = navigated.tabs.find(({ key }) => key === navigated.active);
    expect(navigated.tabs).toHaveLength(2);
    expect(chosen?.key).toBe("mounted-b");
    expect(chosen?.asset).toBe(asset);
    expect(chosen?.origin?.order).toEqual(["a", "b", "c"]);
  });

  it("counts only new files toward the six-tab confirmation", () => {
    const existing = tab("existing", "saved");
    const state = addedReaderTabs(emptyReaderTabs, [existing]);
    const fresh = Array.from({ length: 6 }, (_, i) => tab(`tab-${i}`, `file-${i}`));
    const five = fresh.slice(0, 5);
    expect(uniqueNewReaderTabs(state, [existing, ...five, five[0]]).length)
      .toBeLessThan(confirmReaderTabCount);
    expect(uniqueNewReaderTabs(state, [existing, ...fresh]).length).toBe(confirmReaderTabCount);
  });

  it("preserves the active file across reorder and closing another tab", () => {
    const initial = addedReaderTabs(emptyReaderTabs, [tab("a", "1"), tab("b", "2"), tab("c", "3")]);
    const reordered = movedReaderTab(initial, "c", "a");
    expect(reordered.tabs.map(({ key }) => key)).toEqual(["c", "a", "b"]);
    expect(nextReaderTab(reordered, -1)).toBe("b");
    expect(withoutReaderTabs(reordered, new Set(["a"])).active).toBe("c");
    expect(withoutReaderTabs(reordered, new Set(["c"])).active).toBe("a");
  });

  it("persists order, active and collapsed state without persisting load errors or live assets", () => {
    const first = tab("first", "registered");
    const second = tab("second", "external");
    const state = { tabs: [first, { ...second, error: "一時エラー" }], active: first.key, collapsed: true };
    const restored = readReaderTabs(storedReaderTabs(state));
    expect(restored).toEqual({ tabs: [first, second], active: first.key, collapsed: true });
  });
});

describe("pointer reorder", () => {
  const down = { id: 1, key: "first", x: 10, y: 15, moved: false };

  it("does not reorder clicks or gestures that end outside the strip", () => {
    expect(readerTabPointerMoved(down, { clientX: 13, clientY: 17 })).toBe(false);
    expect(readerTabPointerDestination(down, "second")).toBeUndefined();
    expect(readerTabPointerDestination({ ...down, moved: true })).toBeUndefined();
  });

  it("reorders an actual move onto a different tab", () => {
    expect(readerTabPointerMoved(down, { clientX: 20, clientY: 15 })).toBe(true);
    expect(readerTabPointerDestination({ ...down, moved: true }, "second")).toBe("second");
    expect(readerTabPointerDestination({ ...down, moved: true }, "first")).toBeUndefined();
  });
});

describe("tab shortcuts", () => {
  const keyboard = (key: string, more = {}) => readerTabShortcut({
    key, keyCode: 0, ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
    isComposing: false, defaultPrevented: false, repeat: false, ...more,
  });

  it("distinguishes next, previous and close", () => {
    expect(keyboard("Tab")).toBe(1);
    expect(keyboard("Tab", { shiftKey: true })).toBe(-1);
    expect(keyboard("w")).toBe("close");
    expect(keyboard("W", { shiftKey: true })).toBeNull();
  });

  it("ignores composition and keys already handled by other controls", () => {
    expect(keyboard("w", { isComposing: true })).toBeNull();
    expect(keyboard("w", { keyCode: 229 })).toBeNull();
    expect(keyboard("Tab", { repeat: true })).toBeNull();
    expect(keyboard("Tab", { defaultPrevented: true })).toBeNull();
  });
});
