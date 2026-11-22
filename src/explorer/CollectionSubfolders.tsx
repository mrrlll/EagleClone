import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { DropButton } from "../Dragging";
import { collectionAncestors, FolderSymbol } from "../folderAppearance";
import type { Collection } from "../generated/Collection";
import { invoke } from "../ipc";
import type { createFolderPick } from "../rename/renameStore";

export function CollectionSubfolders({
  parentId,
  useFolderPick,
  onPick,
  onOpen,
  onContextMenu,
}: {
  parentId: string;
  useFolderPick: ReturnType<typeof createFolderPick>;
  onPick: () => void;
  onOpen: (collection: Collection) => void;
  onContextMenu: (event: React.MouseEvent, collection: Collection) => void;
}) {
  const { data } = useQuery({
    queryKey: ["collections"],
    queryFn: () => invoke("collections"),
  });
  const picked = useFolderPick((s) => s.collectionId);
  const section = useRef<HTMLDetailsElement>(null);
  const children = data?.filter((c) => c.parent_id === parentId && !c.filter);
  const hasPick = children?.some((child) => child.id === picked);
  useEffect(
    () => () => useFolderPick.setState({ collectionId: null }),
    [useFolderPick, parentId],
  );
  useEffect(() => {
    if (!hasPick || !section.current) return;
    section.current.open = true;
    section.current
      .querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [hasPick, picked]);
  if (!children?.length) return null;
  const ancestors = [
    `collection:${parentId}`,
    ...collectionAncestors(parentId, data ?? []),
  ];
  const pick = (id: string) => {
    useFolderPick.setState({ collectionId: id });
    onPick();
  };
  return (
    <div className="subfolder-area">
      <details className="subfolder-section" open key={parentId} ref={section}>
        <summary>
          サブフォルダー <small>({children.length})</small>
        </summary>
        <div className="subfolder-grid">
          {children.map((collection) => (
            <DropButton
              type="button"
              target={{ kind: "collection", value: collection.id }}
              key={collection.id}
              className={`subfolder-card${picked === collection.id ? " selected" : ""}`}
              aria-label={`${collection.name}を開く`}
              aria-pressed={picked === collection.id}
              onClick={(event) => {
                if (event.detail === 0) onOpen(collection);
                else pick(collection.id);
              }}
              onDoubleClick={() => onOpen(collection)}
              onContextMenu={(event) => {
                pick(collection.id);
                onContextMenu(event, collection);
              }}
            >
              <span className="folder-art">
                <FolderSymbol
                  id={`collection:${collection.id}`}
                  ancestors={ancestors}
                  fallback="collection"
                />
              </span>
              <strong>{collection.name}</strong>
            </DropButton>
          ))}
        </div>
      </details>
    </div>
  );
}
