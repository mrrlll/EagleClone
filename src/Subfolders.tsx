import { queryKeys } from "./queryKeys";
import { useEffect, useRef, useState } from "react";
import { FolderSymbol } from "./folderAppearance";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "./ipc";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useFolderCovers } from "./folderCovers";
import { Icon } from "./Icon";
import { DropButton } from "./Dragging";
import { isCutPath, useCutPaths } from "./explorer/useFileClipboard";
import { renameFolder, type createFolderPick } from "./rename/renameStore";
import { InlineFolderName } from "./rename/InlineFolderName";
import { renameDiskFolder } from "./rename/renameDiskFolder";
import type { FolderEntry } from "./generated/FolderEntry";
export function Subfolders({
  path,
  recursive,
  useFolderPick,
  onRecursiveChange,
  onOpen,
  onPick,
  onContextMenu,
  onRenamed,
}: {
  path: string;
  /** Files in the subfolders are listed too (saved per folder). */
  recursive: boolean;
  useFolderPick: ReturnType<typeof createFolderPick>;
  onRecursiveChange: (recursive: boolean) => void;
  onOpen: (path: string) => void;
  /** A card was picked with a click: the file selection is cleared. */
  onPick?: () => void;
  onContextMenu?: (event: React.MouseEvent, path: string) => void;
  onRenamed: (from: string, to: string) => void;
}) {
  const qc = useQueryClient();
  const cutPaths = useCutPaths();
  const query = useQuery({
    queryKey: queryKeys.folders(path),
    queryFn: () => invoke("list_folders", { path }),
    staleTime: 30000,
  });
  const picked = useFolderPick((s) => s.path);
  const editing = useFolderPick((s) => s.editing);
  const section = useRef<HTMLDetailsElement>(null);
  const hasPick = query.data?.some((folder) => folder.path === picked);
  // A pick belongs to the folder being shown.
  useEffect(
    () => () => useFolderPick.setState({ path: null, editing: null }),
    [path, useFolderPick],
  );
  useEffect(() => {
    if (!hasPick || !section.current) return;
    section.current.open = true;
    section.current
      .querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [hasPick, picked]);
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
    <div className="subfolder-area">
      <label className="subfolder-recursive">
        <input
          type="checkbox"
          checked={recursive}
          onChange={(event) => onRecursiveChange(event.target.checked)}
        />
        サブフォルダの内容を表示
      </label>
      <details className="subfolder-section" open key={path} ref={section}>
        <summary>
          サブフォルダー <small>({query.data.length})</small>
        </summary>
        <div className="subfolder-grid">
          {query.data.map((folder) => {
            const art = (
              <span className="folder-art">
                <FolderCover path={folder.path} previews={folder.previews} />
              </span>
            );
            if (editing === folder.path)
              return (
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
              );
            return (
              <DropButton
                type="button"
                target={{ kind: "folder", value: folder.path }}
                data-disk-folder={folder.path}
                data-cut={isCutPath(cutPaths, folder.path) || undefined}
                className={
                  picked === folder.path
                    ? "subfolder-card selected"
                    : "subfolder-card"
                }
                key={folder.path}
                aria-label={`${folder.name}を開く`}
                aria-pressed={picked === folder.path}
                title={`${folder.path}\nダブルクリックまたは Enter で開く、F2 で名前を変更`}
                onDoubleClick={() => onOpen(folder.path)}
                onContextMenu={(event) => {
                  pick(folder.path);
                  onContextMenu?.(event, folder.path);
                }}
                // Enter (a click without a pointer) opens; a click picks.
                onClick={(event) => {
                  if (event.detail === 0) onOpen(folder.path);
                  else pick(folder.path);
                }}
                onKeyDown={(event) => {
                  if (event.key === "F2") {
                    event.preventDefault();
                    pick(folder.path);
                    renameFolder(folder.path);
                  }
                }}
              >
                {art}
                <strong>{folder.name}</strong>
                <small>
                  {folder.files} 項目
                  {folder.subfolders > 0 && `、${folder.subfolders} サブフォルダー`}
                </small>
              </DropButton>
            );
          })}
        </div>
      </details>
    </div>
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
