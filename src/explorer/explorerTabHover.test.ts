import { afterEach, describe, expect, it, vi } from "vitest";
import { createTabHover, isExplorerDropHeading } from "./explorerTabHover";

const first = { paneId: "primary" as const, tabId: "first" };
const second = { paneId: "primary" as const, tabId: "second" };

afterEach(() => vi.useRealTimers());

describe("explorer file drag hover", () => {
  it("activates a different tab in the same pane after 500 ms", () => {
    vi.useFakeTimers();
    const activate = vi.fn();
    const hover = createTabHover(activate);
    hover.enter(second);
    vi.advanceTimersByTime(499);
    hover.enter(second);
    expect(activate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(activate).toHaveBeenCalledExactlyOnceWith(second);
  });

  it("restarts the delay on target changes and cancels when leaving or ending the drag", () => {
    vi.useFakeTimers();
    const activate = vi.fn();
    const hover = createTabHover(activate);
    hover.enter(first);
    vi.advanceTimersByTime(499);
    hover.enter(second);
    vi.advanceTimersByTime(499);
    hover.enter(undefined);
    vi.advanceTimersByTime(1);
    hover.enter(first);
    hover.clear();
    vi.advanceTimersByTime(1000);
    expect(activate).not.toHaveBeenCalled();
  });
});

it("excludes column headings and their descendants only when explorer tabs are enabled", () => {
  const hitBelow = (selector: string) =>
    ({
      closest: (query: string) =>
        query.split(", ").includes(selector) ? {} : null,
    }) as unknown as Element;
  const resizeHandle = hitBelow(".asset-list-header");
  expect(isExplorerDropHeading(resizeHandle, true)).toBe(true);
  expect(isExplorerDropHeading(resizeHandle, false)).toBe(false);
  expect(
    isExplorerDropHeading(hitBelow("[data-explorer-tab-strip]"), true),
  ).toBe(true);
  expect(isExplorerDropHeading(hitBelow(".folder-view"), true)).toBe(false);
});
