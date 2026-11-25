import { afterEach, describe, expect, it, vi } from "vitest";
import { isDialogOpen, isEditableTarget, shouldIgnoreKey } from "./keyboard";

afterEach(() => vi.unstubAllGlobals());

describe("keyboard guards", () => {
  it("uses the selector supplied by each reader", () => {
    const target = {
      closest: vi.fn((selector: string) =>
        selector.includes("textarea") ? ({} as Element) : null,
      ),
    };
    expect(isEditableTarget(target)).toBe(true);
    expect(isEditableTarget(target, "input,select")).toBe(false);
    expect(isEditableTarget(target, "input,textarea,select")).toBe(true);
  });

  it("counts any element with the dialog role", () => {
    const querySelector = vi.fn().mockReturnValueOnce(null).mockReturnValue({});
    vi.stubGlobal("document", { querySelector });
    expect(isDialogOpen()).toBe(false);
    expect(isDialogOpen()).toBe(true);
    expect(querySelector).toHaveBeenCalledWith('[role="dialog"]');
  });

  it("checks only the requested flags and reads React composition from the native event", () => {
    const native = { isComposing: false, defaultPrevented: true, altKey: true };
    expect(shouldIgnoreKey(native, "isComposing", "repeat")).toBe(false);
    expect(shouldIgnoreKey(native, "defaultPrevented")).toBe(true);
    expect(shouldIgnoreKey(native, "altKey")).toBe(true);
    expect(
      shouldIgnoreKey(
        { ...native, nativeEvent: { isComposing: true } },
        "isComposing",
      ),
    ).toBe(true);
  });
});
