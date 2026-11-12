import type { ComponentProps } from "react";
import { useId, useMemo } from "react";
import {
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
} from "@dnd-kit/react";
import type { Asset } from "./generated/Asset";

export type DropTarget = {
  kind: "folder" | "collection" | "tag";
  value: string;
};
export const organizerSensors = [
  PointerSensor.configure({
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
  disabled,
  ...props
}: ComponentProps<"button"> & { asset: Asset; index: number }) {
  const data = useMemo(() => ({ asset, index }), [asset, index]);
  const drag = useDraggable({
    id: `asset:${asset.id}`,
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
  dropDisabled = false,
  ...props
}: ComponentProps<"button"> & { target: DropTarget; dropDisabled?: boolean }) {
  const instance = useId();
  const drop = useDroppable({
    id: `${instance}:${target.kind}:${target.value}`,
    data: { target },
    disabled: dropDisabled,
  });
  return (
    <button
      {...props}
      ref={drop.ref}
      data-drop-target={drop.isDropTarget || undefined}
    />
  );
}
