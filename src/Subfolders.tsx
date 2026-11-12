import { FolderSymbol } from "./folderAppearance";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "./ipc";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useFolderCovers } from "./folderCovers";
import { Icon } from "./Icon";
export function Subfolders({
  path,
  onOpen,
  onContextMenu,
}: {
  path: string;
  onOpen: (path: string) => void;
  onContextMenu?: (event: React.MouseEvent, path: string) => void;
}) {
  const query = useQuery({
    queryKey: ["folders", path],
    queryFn: () => invoke("list_folders", { path }),
    staleTime: 30000,
  });
  if (query.isError)
    return (
      <div className="folder-read-error">
        <span>サブフォルダを読み込めませんでした。</span>
        <button onClick={() => void query.refetch()}>再試行</button>
      </div>
    );
  if (!query.data?.length) return null;
  return (
    <details className="subfolder-section" open key={path}>
      <summary>
        サブフォルダ <small>({query.data.length})</small>
      </summary>
      <div className="subfolder-grid">
        {query.data.map((folder) => (
          <button
            className="subfolder-card"
            key={folder.path}
            aria-label={`${folder.name}を開く`}
            title={`${folder.path}\nダブルクリックで開く`}
            onDoubleClick={() => onOpen(folder.path)}
            onContextMenu={(event) => onContextMenu?.(event, folder.path)}
            onClick={(event) => {
              if (event.detail === 0) onOpen(folder.path);
            }}
          >
            <span className="folder-art">
              <FolderCover path={folder.path} />
            </span>
            <strong>{folder.name}</strong>
            <small>フォルダ</small>
          </button>
        ))}
      </div>
    </details>
  );
}

function FolderCover({ path }: { path: string }) {
  const id = useFolderCovers((state) => state.covers[path]);
  const query = useQuery({
    queryKey: ["folder-cover", id],
    queryFn: () => invoke("get_asset", { id: id! }),
    enabled: !!id,
    retry: false,
  });
  if (!query.data?.thumbnail) return <FolderSymbol id={path} />;
  return (
    <img
      className="folder-cover-image"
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
