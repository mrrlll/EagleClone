import { queryKeys } from "./queryKeys";
import { collectionAncestors, FolderSymbol } from "./folderAppearance";
import { useState } from "react";
import { Icon } from "./Icon";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "./ipc";
import type { Collection } from "./generated/Collection";
import type { Selection } from "./generated/Selection";
import { DropButton } from "./Dragging";
import { home } from "./app/useLibraryLocation";
import { CollectionEditor } from "./CollectionEditor";
import { collectionPath } from "./collectionModel";
import { useCollectionCounts } from "./smart/SmartFolderPanel";
import { useSettings } from "./settings/settingsStore";

export function CollectionPanel({
  active,
  onSelect,
  selection,
  selectedCount,
  onError,
  onContextMenu,
}: {
  active: string | null;
  onSelect: (c: Collection | null) => void;
  selection: Selection;
  selectedCount: number;
  onError: (e: string) => void;
  onContextMenu?: (event: React.MouseEvent, collection: Collection) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [editing, setEditing] = useState<Collection | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const doubleClick = useSettings((s) => s.saved.sidebar.folderDoubleClick);
  const showCounts = useSettings((s) => s.saved.general.showCounts);
  const query = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  async function save() {
    try {
      const c = await invoke("save_collection", {
        collection: {
          id: "",
          name,
          parent_id: parent || null,
          filter: null,
        },
      });
      setName("");
      await qc.invalidateQueries({ queryKey: queryKeys.collections() });
      onSelect(c);
    } catch (e) {
      onError(String(e));
    }
  }
  async function assign(id: string) {
    try {
      await invoke("assign_selection", {
        id,
        selection,
        remove: false,
      });
      await qc.invalidateQueries({ queryKey: queryKeys.assets() });
      await qc.invalidateQueries({ queryKey: queryKeys.assetCollections() });
    } catch (e) {
      onError(String(e));
    }
  }
  const counts = useCollectionCounts();
  function render(parentId: string | null, depth = 0): React.ReactNode {
    return query.data
      ?.filter((c) => c.parent_id === parentId && !c.filter)
      .map((c) => (
        <div key={c.id}>
          <div className="collection-row" style={{ paddingLeft: depth * 12 }}>
            {query.data?.some((child) => child.parent_id === c.id) ? (
              <button
                className="collection-toggle"
                aria-label={`${c.name}を${collapsed.has(c.id) ? "展開" : "折りたたむ"}`}
                aria-expanded={!collapsed.has(c.id)}
                onClick={() => toggle(c.id)}
              >
                <Icon
                  name="chevron"
                  style={{
                    transform: collapsed.has(c.id)
                      ? undefined
                      : "rotate(90deg)",
                  }}
                />
              </button>
            ) : (
              <span className="collection-toggle-spacer" />
            )}
            <DropButton
              target={{ kind: "collection", value: c.id }}
              location={{ ...home, collection: c }}
              className={`collection-name${active === c.id ? " active" : ""}`}
              onClick={() => onSelect(c)}
              onDoubleClick={() => {
                // 環境設定 → サイドバー → ダブルクリック.
                if (doubleClick === "edit") setEditing(c);
                else toggle(c.id);
              }}
              onContextMenu={(event) => onContextMenu?.(event, c)}
            >
              <FolderSymbol
                id={`collection:${c.id}`}
                ancestors={collectionAncestors(c.id, query.data ?? [])}
                fallback={c.filter ? "settings" : "collection"}
              />
              <span className="collection-title">{c.name}</span>
              <small className="folder-count">
                {showCounts && counts.get(c.id)?.toLocaleString()}
              </small>
            </DropButton>
            {selectedCount > 0 && !c.filter && (
              <button
                className="collection-row-action"
                title="選択画像を追加"
                onClick={() => assign(c.id)}
              >
                ＋
              </button>
            )}
            <button
              className="collection-row-action"
              title="フォルダを編集"
              aria-label={`${c.name}を編集`}
              onClick={() => setEditing(c)}
            >
              <Icon name="more" />
            </button>
          </div>
          {!collapsed.has(c.id) && render(c.id, depth + 1)}
        </div>
      ));
  }
  return (
    <>
      <span className="eyebrow">
        フォルダ
        {query.data?.some((c) => !c.filter)
          ? ` (${query.data.filter((c) => !c.filter).length})`
          : ""}
      </span>
      {query.error && <p role="alert">{String(query.error)}</p>}
      {render(null)}
      <details className="collection-create">
        <summary>+ 新しいフォルダ</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input
            aria-label="フォルダ名"
            placeholder="フォルダ名"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <select
            aria-label="親フォルダ"
            value={parent}
            onChange={(e) => setParent(e.target.value)}
          >
            <option value="">最上位</option>
            {query.data
              ?.filter((c) => !c.filter)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {collectionPath(c, query.data ?? [])}
                </option>
              ))}
          </select>
          <button>作成</button>
        </form>
      </details>
      {editing && (
        <CollectionEditor
          key={editing.id}
          collection={editing}
          collections={query.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={(c) => {
            if (active === c.id) onSelect(c);
          }}
          onDeleted={(id) => {
            if (active === id) onSelect(null);
          }}
        />
      )}
    </>
  );
}
