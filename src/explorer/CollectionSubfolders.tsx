import { queryKeys } from "../queryKeys";
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DropButton } from "../Dragging";
import { collectionAncestors, FolderSymbol } from "../folderAppearance";
import type { Collection } from "../generated/Collection";
import { invoke } from "../ipc";
import type { createFolderPick } from "../rename/renameStore";
import { InlineFolderName } from "../rename/InlineFolderName";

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
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  const picked = useFolderPick((s) => s.collectionId);
  const editing = useFolderPick((s) => s.editing);
  const section = useRef<HTMLDetailsElement>(null);
  const children = data?.filter((c) => c.parent_id === parentId && !c.filter);
  const hasPick = children?.some((child) => child.id === picked);
  useEffect(
    () => () => useFolderPick.setState({ collectionId: null, editing: null }),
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
          {children.map((collection) => {
            const art = (
              <span className="folder-art">
                <FolderSymbol
                  id={`collection:${collection.id}`}
                  ancestors={ancestors}
                  fallback="collection"
                />
              </span>
            );
            if (editing === collection.id)
              return (
                <InlineFolderName
                  key={collection.id}
                  name={collection.name}
                  art={art}
                  onSave={async (name) => {
                    await invoke("rename_collection", { id: collection.id, name });
                    await qc.invalidateQueries({ queryKey: queryKeys.collections() });
                  }}
                  onClose={() =>
                    useFolderPick.setState((state) =>
                      state.editing === collection.id ? { editing: null } : state,
                    )
                  }
                />
              );
            return (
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
                {art}
                <strong>{collection.name}</strong>
              </DropButton>
            );
          })}
        </div>
      </details>
    </div>
  );
}
