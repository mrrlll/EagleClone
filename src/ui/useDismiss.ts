import { useEffect, useEffectEvent, type RefObject } from "react";

type Options = {
  enabled?: boolean;
  anchor?: Element | null;
  anchorRef?: RefObject<Element | null>;
  escape?: boolean;
  capture?: boolean;
  alsoDismissOnKey?: (event: KeyboardEvent) => boolean;
  scope?: unknown;
};

export function useDismiss(
  ref: RefObject<Element | null>,
  onDismiss: (event: PointerEvent | KeyboardEvent) => void,
  {
    enabled = true,
    anchor,
    anchorRef,
    escape = true,
    capture = true,
    alsoDismissOnKey,
    scope,
  }: Options = {},
) {
  const dismiss = useEffectEvent(onDismiss);
  const extraKey = useEffectEvent((event: KeyboardEvent) =>
    alsoDismissOnKey?.(event),
  );
  const listenKeys = escape || !!alsoDismissOnKey;

  useEffect(() => {
    if (!enabled) return;
    const pointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !ref.current?.contains(target) &&
        !anchor?.contains(target) &&
        !anchorRef?.current?.contains(target)
      )
        dismiss(event);
    };
    const key = (event: KeyboardEvent) => {
      if (extraKey(event) || (escape && event.key === "Escape")) dismiss(event);
    };
    document.addEventListener("pointerdown", pointer, capture);
    if (listenKeys) document.addEventListener("keydown", key, capture);
    return () => {
      document.removeEventListener("pointerdown", pointer, capture);
      if (listenKeys) document.removeEventListener("keydown", key, capture);
    };
  }, [ref, anchor, anchorRef, enabled, escape, capture, listenKeys, scope]);
}
