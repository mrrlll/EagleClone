import { queryKeys } from "../queryKeys";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../ui/Icon";
import { TreeLabel } from "../ui/TreeRow";
import { FolderSymbol } from "../explorer/folderAppearance";
import type { Collection } from "../generated/Collection";
import { useSmartFolderDialog } from "./dialogStore";
import { useSettings } from "../settings/settingsStore";
import { DropButton } from "../explorer/Dragging";
import { home, type LibraryLocation } from "../app/useLibraryLocation";
import "./smart-folder.css";

/** Sidebar section listing saved searches. Ordinary folders live in CollectionPanel. */
export function SmartFolderPanel({
  active,
  onSelect,
  onContextMenu,
  onOpenInTab,
}: {
  active: string | null;
  onSelect: (collection: Collection) => void;
  onOpenInTab?: (location: LibraryLocation) => void;
  onContextMenu: (event: React.MouseEvent, collection: Collection) => void;
}) {
  const open = useSmartFolderDialog((state) => state.open);
  const collections = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  const counts = useCollectionCounts();
  const showCounts = useSettings((s) => s.saved.general.showCounts);
  const smart = (collections.data ?? []).filter((c) => c.filter);
  return (
    <section className="smart-folders" aria-label="スマートフォルダ">
      <div className="section-heading">
        <span className="eyebrow">スマートフォルダ</span>
        <button
          aria-label="スマートフォルダを作成"
          title="スマートフォルダを作成"
          onClick={() => open()}
        >
          <Icon name="plus" />
        </button>
      </div>
      {smart.length === 0 && !collections.isPending && (
        <p className="smart-folder-empty">条件に合うファイルを自動で集めます</p>
      )}
      {smart.map((c) => (
        <div key={c.id} className="collection-row">
          <span className="collection-toggle-spacer" />
          <DropButton
            location={{ ...home, collection: c }}
            onOpenInTab={onOpenInTab}
            className={`collection-name${active === c.id ? " active" : ""}`}
            title={c.name}
            onClick={() => onSelect(c)}
            onDoubleClick={() => open({ collection: c })}
            onContextMenu={(event) => onContextMenu(event, c)}
          >
            <FolderSymbol id={`collection:${c.id}`} fallback="settings" />
            <TreeLabel
              name={c.name}
              count={counts.get(c.id)}
              showCount={showCounts}
            />
          </DropButton>
          <button
            className="collection-row-action"
            title="条件を編集"
            aria-label={`${c.name}の条件を編集`}
            onClick={() => open({ collection: c })}
          >
            <Icon name="sliders" />
          </button>
        </div>
      ))}
    </section>
  );
}

/** File counts per folder. Keyed under "assets" so any change to files refreshes it. */
export function useCollectionCounts() {
  const query = useQuery({
    queryKey: queryKeys.assetCollectionCounts(),
    queryFn: () => invoke("collection_counts"),
    staleTime: 5_000,
  });
  return new Map((query.data ?? []).map((entry) => [entry.id, entry.count]));
}
