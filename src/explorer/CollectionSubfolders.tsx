import { queryKeys } from "../queryKeys";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { collectionAncestors, FolderSymbol } from "../folderAppearance";
import type { Collection } from "../generated/Collection";
import { invoke } from "../ipc";
import type { createFolderPick } from "../rename/renameStore";
import { InlineFolderName } from "../rename/InlineFolderName";
import { SubfolderGrid } from "./SubfolderGrid";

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
  const children = data?.filter((c) => c.parent_id === parentId && !c.filter);
  useEffect(
    () => () => useFolderPick.setState({ collectionId: null, editing: null }),
    [useFolderPick, parentId],
  );
  if (!children?.length) return null;
  const ancestors = [
    `collection:${parentId}`,
    ...collectionAncestors(parentId, data ?? []),
  ];
  return (
    <SubfolderGrid
      sectionKey={parentId}
      items={children}
      itemId={(collection) => collection.id}
      itemName={(collection) => collection.name}
      picked={picked}
      editing={editing}
      target={(collection) => ({ kind: "collection", value: collection.id })}
      art={(collection) => (
        <FolderSymbol
          id={`collection:${collection.id}`}
          ancestors={ancestors}
          fallback="collection"
        />
      )}
      renderEditor={(collection, art) => (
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
      )}
      onOpen={onOpen}
      onPick={(collection) => {
        useFolderPick.setState({ collectionId: collection.id });
        onPick();
      }}
      onContextMenu={onContextMenu}
    />
  );
}
