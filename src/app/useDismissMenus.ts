import { useEffect } from "react";

const openMenus =
  ".library-menu[open], .view-menu[open], .filter-menu[open], .library-tools[open], .membership-picker[open]";

/** Closes `<details>` menus on outside press or Escape. Dialogs keep their own handling. */
export function useDismissMenus() {
  useEffect(() => {
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      const target = event.target;
      if (
        event instanceof PointerEvent &&
        target instanceof Element &&
        target.closest('[role="dialog"]')
      )
        return;
      for (const menu of document.querySelectorAll<HTMLDetailsElement>(
        openMenus,
      )) {
        if (
          event instanceof KeyboardEvent ||
          (target instanceof Node && !menu.contains(target))
        )
          menu.open = false;
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);
}
