const editable = "input,textarea,select,[contenteditable=true]";

export function isEditableTarget(
  target: Pick<Element, "closest">,
  selector = editable,
) {
  return target.closest(selector) !== null;
}

export function isDialogOpen() {
  return document.querySelector('[role="dialog"]') !== null;
}

type KeyCheck =
  | "isComposing"
  | "defaultPrevented"
  | "repeat"
  | "altKey"
  | "ctrlKey"
  | "metaKey"
  | "shiftKey";

type KeyState = Partial<Pick<KeyboardEvent, KeyCheck>> & {
  nativeEvent?: Pick<KeyboardEvent, "isComposing">;
};

/** Check only the conditions that the caller needs for its shortcut. */
export function shouldIgnoreKey(event: KeyState, ...checks: KeyCheck[]) {
  return checks.some((check) =>
    check === "isComposing"
      ? (event.nativeEvent?.isComposing ?? event.isComposing ?? false)
      : (event[check] ?? false),
  );
}
