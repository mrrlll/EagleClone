export type ReaderTabPointer = {
  id: number;
  key: string;
  x: number;
  y: number;
  moved: boolean;
};

export function readerTabPointerMoved(
  drag: ReaderTabPointer,
  event: Pick<PointerEvent, "clientX" | "clientY">,
) {
  return drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 6;
}

export function readerTabPointerDestination(
  drag: ReaderTabPointer,
  destination?: string,
) {
  return drag.moved && destination && destination !== drag.key ? destination : undefined;
}
