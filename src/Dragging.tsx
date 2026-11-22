import type { ComponentProps } from "react";
import { useCallback, useId, useMemo } from "react";
import { PointerActivationConstraints } from "@dnd-kit/dom";
import {
  defaultCollisionDetection,
  pointerIntersection,
  type CollisionDetector,
} from "@dnd-kit/collision";
import {
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
} from "@dnd-kit/react";
import type { Asset } from "./generated/Asset";
import type { LibraryLocation } from "./app/useLibraryLocation";
import type { ExplorerEdge, ExplorerPaneId } from "./explorer/explorerStore";

export type DropTarget = {
  kind: "folder" | "collection" | "tag";
  value: string;
  /** A whole-pane target only accepts files from another pane. */
  paneId?: ExplorerPaneId;
};
export type DragSource =
  | { kind: "asset"; asset: Asset; index: number; paneId: ExplorerPaneId }
  | { kind: "location"; location: LibraryLocation };
export type LocationDropTarget = {
  paneId: ExplorerPaneId;
  edge: ExplorerEdge;
};
// A wide list row can overlap a sidebar button while the mouse is still
// inside an explorer. Pointer drops must go where the mouse actually is.
export const organizerCollision: CollisionDetector = (input) =>
  input.dragOperation.activatorEvent instanceof KeyboardEvent
    ? defaultCollisionDetection(input)
    : pointerIntersection(input);
export const organizerSensors = [
  PointerSensor.configure({
    activationConstraints: (event, source) => {
      if (source.type === "location")
        return [new PointerActivationConstraints.Distance({ value: 8 })];
      const defaults = PointerSensor.defaults.activationConstraints;
      return typeof defaults === "function"
        ? defaults(event, source)
        : defaults;
    },
    preventActivation: (event) =>
      event.button !== 0 || !!(event.target as Element)?.closest(".tile-check"),
  }),
  KeyboardSensor.configure({
    preventActivation: (event) => !(event.ctrlKey && event.shiftKey),
  }),
];
export function DraggableTile({
  asset,
  index,
  paneId,
  disabled,
  ...props
}: ComponentProps<"button"> & {
  asset: Asset;
  index: number;
  paneId: ExplorerPaneId;
}) {
  const instance = useId();
  const data = useMemo(
    () => ({ kind: "asset" as const, asset, index, paneId }),
    [asset, index, paneId],
  );
  const drag = useDraggable({
    id: `asset:${paneId}:${asset.id}:${instance}`,
    type: "asset",
    data,
    disabled,
  });
  return (
    <button
      {...props}
      ref={drag.ref}
      data-dragging={drag.isDragging || undefined}
      aria-keyshortcuts="Control+Shift+Space"
      title="ドラッグして分類・移動。Ctrl+Shift+Spaceでキーボード操作を開始し、矢印で移動、Enterで確定、Escで中止。"
    />
  );
}
export function DropButton({
  target,
  location,
  dropDisabled = false,
  ...props
}: ComponentProps<"button"> &
  (
    | { target: DropTarget; location?: LibraryLocation; dropDisabled?: boolean }
    | { target?: undefined; location: LibraryLocation; dropDisabled?: boolean }
  )) {
  const instance = useId();
  const drop = useDroppable({
    id: `organize:${instance}`,
    accept: "asset",
    collisionDetector: organizerCollision,
    data: { target },
    disabled: !target || dropDisabled,
  });
  const drag = useDraggable({
    id: `location:${location?.source ?? location?.collection?.id ?? ""}:${instance}`,
    type: "location",
    data: { kind: "location", location },
    disabled: !location,
  });
  const ref = useCallback(
    (el: HTMLButtonElement | null) => {
      drop.ref(el);
      drag.ref(el);
    },
    [drop.ref, drag.ref],
  );
  if (!location)
    return (
      <button
        {...props}
        ref={drop.ref}
        data-drop-target={drop.isDropTarget || undefined}
      />
    );
  return (
    <button
      {...props}
      ref={ref}
      data-drop-target={drop.isDropTarget || undefined}
      data-dragging={drag.isDragging || undefined}
      aria-keyshortcuts="Control+Shift+Space"
    />
  );
}
