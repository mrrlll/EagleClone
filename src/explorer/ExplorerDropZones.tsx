import { useDroppable } from "@dnd-kit/react";
import { organizerCollision, type LocationDropTarget } from "../Dragging";
import type { ExplorerEdge, ExplorerPaneId } from "./explorerStore";

const edges: ExplorerEdge[] = ["top", "bottom", "left", "right", "center"];

function DropZone({ paneId, edge }: LocationDropTarget) {
  const drop = useDroppable({
    id: `location-drop:${paneId}:${edge}`,
    accept: "location",
    collisionDetector: organizerCollision,
    data: { locationTarget: { paneId, edge } satisfies LocationDropTarget },
  });
  return (
    <div
      ref={drop.ref}
      data-edge={edge}
      data-drop-target={drop.isDropTarget || undefined}
    />
  );
}

export function ExplorerDropZones({
  paneId,
  split,
}: {
  paneId: ExplorerPaneId;
  split: boolean;
}) {
  return (
    <div
      className="explorer-drop-zones"
      data-replace={split || undefined}
      aria-hidden="true"
    >
      {edges.map((edge) => (
        <DropZone key={edge} paneId={paneId} edge={edge} />
      ))}
    </div>
  );
}
