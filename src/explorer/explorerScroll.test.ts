import { expect, it } from "vitest";
import { explorerScrollTop } from "./explorerScroll";

it.each([100, 170])(
  "reveals a deep list row below the header at thumbnail size %i",
  (size) => {
    const stickyHeading = 30;
    const rowHeight = Math.round((size * 32) / 170) + 8;
    const target = 300 * rowHeight + stickyHeading;
    expect(target - explorerScrollTop(target, stickyHeading)).toBe(
      stickyHeading,
    );
    expect(target - explorerScrollTop(target, stickyHeading, 42)).toBe(42);
  },
);
