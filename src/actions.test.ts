import { expect, it, vi } from "vitest";
import { matchesShortcut, menuAction, shortcutGroups } from "./actions";

it("uses the same rename action in the keyboard, settings and menu", () => {
  const run = vi.fn();
  const action = menuAction("rename", run);
  expect(
    matchesShortcut("rename", {
      key: action.shortcut,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    }),
  ).toBe(true);
  expect(shortcutGroups[0].items).toContainEqual([
    "名前を変更",
    action.shortcut,
  ]);
  action.run();
  expect(run).toHaveBeenCalledOnce();
});
