import { queryKeys } from "../queryKeys";
import { useState } from "react";
import { FolderSymbol } from "./folderAppearance";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useFolderCovers } from "./folderCovers";
import { Icon } from "../ui/Icon";
import { isCutPath, useCutPaths } from "./useFileClipboard";
import { renameFolder, type createFolderPick } from "../rename/renameStore";
import { InlineFolderName } from "../rename/InlineFolderName";
import { renameDiskFolder } from "../useOperationPlanner";
import { SubfolderGrid } from "./SubfolderGrid";
import { home } from "../app/useLibraryLocation";
import { showsSubfolders, subfolderQuery } from "./folderSubfolders";
import type { FolderEntry } from "../generated/FolderEntry";
export function Subfolders({
  path,
  recursive,
  useFolderPick,
  onRecursiveChange,
  onOpen,
  onOpenInTab,
  onPick,
  onContextMenu,
  onToggle,
  onRenamed,
}: {
  path: string;
  /** Files in the subfolders are listed too (saved per folder). */
  recursive: boolean;
  useFolderPick: ReturnType<typeof createFolderPick>;
  onRecursiveChange: (recursive: boolean) => void;
  onOpen: (path: string) => void;
  onToggle?: () => void;
  onOpenInTab?: (path: string) => void;
  /** A card was picked with a click: the file selection is cleared. */
  onPick?: () => void;
  onContextMenu?: (event: React.MouseEvent, path: string) => void;
  onRenamed: (from: string, to: string) => void;
}) {
  const qc = useQueryClient();
  const cutPaths = useCutPaths();
  const query = useQuery(subfolderQuery(path));
  const picked = useFolderPick((s) => s.path);
  const editing = useFolderPick((s) => s.editing);
  const pick = (folder: string) => {
    useFolderPick.setState({ path: folder });
    onPick?.();
  };
  if (query.isError)
    return (
      <div className="folder-read-error">
        <span>サブフォルダを読み込めませんでした。</span>
        <button onClick={() => void query.refetch()}>再試行</button>
      </div>
    );
  if (!query.data?.length) return null;
  return (
    <SubfolderGrid
      sectionKey={path}
      items={query.data}
      itemId={(folder) => folder.path}
      itemName={(folder) => folder.name}
      picked={picked}
      editing={editing}
      before={
        <label className="subfolder-recursive">
          <input
            type="checkbox"
            checked={recursive}
            onChange={(event) => onRecursiveChange(event.target.checked)}
          />
          サブフォルダの内容を表示
        </label>
      }
      target={(folder) => ({ kind: "folder", value: folder.path })}
      location={(folder) => ({ ...home, source: folder.path, includeSubfolders: showsSubfolders(folder.path) })}
      onOpenInTab={onOpenInTab ? (folder) => onOpenInTab(folder.path) : undefined}
      art={(folder) => (
        <FolderCover path={folder.path} previews={folder.previews} />
      )}
      details={(folder) => (
        <small>
          {folder.files} 項目
          {folder.subfolders > 0 && `、${folder.subfolders} サブフォルダー`}
        </small>
      )}
      cardProps={(folder) => ({
        "data-disk-folder": folder.path,
        "data-cut": isCutPath(cutPaths, folder.path) || undefined,
        title: `${folder.path}\nダブルクリックまたは Enter で開く、F2 で名前を変更`,
        onKeyDown: (event) => {
          if (event.key === "F2") {
            event.preventDefault();
            pick(folder.path);
            renameFolder(folder.path);
          }
        },
      })}
      renderEditor={(folder, art) => (
        <InlineFolderName
          key={folder.path}
          name={folder.name}
          art={art}
          diskFolder={folder.path}
          onSave={(name) =>
            renameDiskFolder(qc, folder.path, name, (from, to) => {
              onRenamed(from, to);
              qc.setQueryData<FolderEntry[]>(["folders", path], (items) =>
                items?.map((item) =>
                  item.path === from ? { ...item, path: to, name } : item,
                ),
              );
            })
          }
          onClose={() =>
            useFolderPick.setState((state) =>
              state.editing === folder.path ? { editing: null } : state,
            )
          }
        />
      )}
      onOpen={(folder) => onOpen(folder.path)}
      onPick={(folder) => pick(folder.path)}
      onToggle={onToggle}
      onContextMenu={(event, folder) => onContextMenu?.(event, folder.path)}
    />
  );
}

function FolderCover({
  path,
  previews,
}: {
  path: string;
  /** Thumbnails of the first files inside, used when no cover is chosen. */
  previews: string[];
}) {
  const id = useFolderCovers((state) => state.covers[path]);
  const query = useQuery({
    queryKey: queryKeys.folderCover(id),
    queryFn: () => invoke("get_asset", { id: id! }),
    enabled: !!id,
    retry: false,
  });
  if (!query.data?.thumbnail)
    return previews.length ? (
      <FirstPreview previews={previews} />
    ) : (
      <FolderSymbol id={path} />
    );
  return (
    <img
      className="folder-preview folder-cover-image"
      src={convertFileSrc(query.data.thumbnail)}
      alt="フォルダカバー"
      onError={() => {
        void invoke("prioritize_assets", { ids: [id!] }).then(() =>
          query.refetch(),
        );
      }}
    />
  );
}

/**
 * The first file inside, like Eagle's folder cards; when a thumbnail cannot
 * be shown, the next one stands in.
 */
function FirstPreview({ previews }: { previews: string[] }) {
  const [broken, setBroken] = useState<string[]>([]);
  const shown = previews.find((p) => !broken.includes(p));
  if (!shown) return <Icon name="folder" />;
  return (
    <img
      key={shown}
      className="folder-preview"
      src={convertFileSrc(shown)}
      alt=""
      draggable={false}
      onError={() => setBroken((old) => [...old, shown])}
    />
  );
}
