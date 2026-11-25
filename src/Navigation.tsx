import { queryKeys } from "./queryKeys";
import { FolderSymbol } from "./folderAppearance";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useQueries } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { invoke } from "./ipc";
import type { FolderEntry } from "./generated/FolderEntry";
import { DropButton } from "./Dragging";
import { showsSubfolders } from "./folderSubfolders";
import { home } from "./app/useLibraryLocation";
import { isCutPath, useCutPaths } from "./explorer/useFileClipboard";

export function FolderTree({
  roots,
  active,
  onSelect,
  onContextMenu,
}: {
  roots: { path: string }[];
  active: string | null;
  onSelect: (path: string) => void;
  onContextMenu?: (
    event: React.MouseEvent,
    path: string,
    controls: import("./ContextActions").FolderControls,
  ) => void;
}) {
  const cutPaths = useCutPaths();
  const [expanded, setExpanded] = useState<string[]>([]);
  useEffect(() => {
    if (!active) return;
    const ancestors: string[] = [];
    for (const root of roots) {
      if (
        active.toLowerCase() === root.path.toLowerCase() ||
        active.toLowerCase().startsWith(root.path.toLowerCase() + "\\")
      ) {
        let path = active;
        while (path.length >= root.path.length) {
          ancestors.push(path);
          const index = path.lastIndexOf("\\");
          if (index < root.path.length) break;
          path = path.slice(0, index);
        }
      }
    }
    setExpanded((old) => [...new Set([...old, ...ancestors])]);
  }, [active, roots]);
  // Roots are listed even when collapsed, to know whether they need a toggle.
  const listed = useMemo(
    () => [...new Set([...roots.map((r) => r.path), ...expanded])],
    [roots, expanded],
  );
  const queries = useQueries({
    queries: listed.map((path) => ({
      queryKey: queryKeys.folders(path),
      queryFn: () => invoke("list_folders", { path }),
      staleTime: 30_000,
    })),
  });
  const entries = useMemo(() => {
    const children = new Map(listed.map((path, i) => [path, queries[i]]));
    const result: {
      key: string;
      path: string;
      name: string;
      depth: number;
      /** False once the folder is known to have no subfolders. */
      hasChildren: boolean;
      message?: string;
    }[] = [];
    function walk(
      path: string,
      name: string,
      depth: number,
      root: string,
      known?: boolean,
    ) {
      const q = children.get(path);
      const hasChildren = q?.data ? q.data.length > 0 : (known ?? true);
      const key = JSON.stringify([root, path]);
      result.push({ key, path, name, depth, hasChildren });
      if (!q || !expanded.includes(path)) return;
      if (q.isError || q.isPending)
        result.push({
          key: key + ":message",
          path,
          name: "",
          depth: depth + 1,
          hasChildren: false,
          message: q.isError ? "読込失敗 — クリックで再試行" : "読み込み中…",
        });
      else
        for (const child of q.data ?? [])
          walk(child.path, child.name, depth + 1, root, child.has_children);
    }
    for (const root of roots)
      walk(
        root.path,
        root.path.split(/[\\/]/).filter(Boolean).at(-1) ?? root.path,
        0,
        root.path,
      );
    return result;
  }, [roots, expanded, listed, queries]);
  const ref = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: entries.length,
    getScrollElement: () => ref.current,
    // Pending children can insert a row while a sibling is already draggable.
    getItemKey: (index) => entries[index].key,
    estimateSize: () => 27,
    overscan: 4,
  });
  return (
    <div ref={ref} className="navigation-scroll" aria-label="参照フォルダ">
      <div style={{ height: rows.getTotalSize(), position: "relative" }}>
        {rows.getVirtualItems().map((row) => {
          const entry = entries[row.index];
          const isOpen = expanded.includes(entry.path);
          return (
            <div
              key={row.key}
              className="folder-row"
              style={{
                position: "absolute",
                top: row.start,
                height: row.size,
                width: "100%",
                paddingLeft: entry.depth * 12,
              }}
            >
              {entry.message ? (
                <button
                  className="navigation-message"
                  onClick={() =>
                    void queries[listed.indexOf(entry.path)]?.refetch()
                  }
                >
                  {entry.message}
                </button>
              ) : (
                <>
                  {!entry.hasChildren ? (
                    <span className="collection-toggle-spacer" aria-hidden />
                  ) : (
                    <button
                      aria-label={`${entry.name}を${isOpen ? "折りたたむ" : "展開"}`}
                      aria-expanded={isOpen}
                      className="folder-toggle"
                      onClick={() =>
                        setExpanded((old) =>
                          isOpen
                            ? old.filter((p) => p !== entry.path)
                            : [...old, entry.path],
                        )
                      }
                    >
                      <Icon
                        name="chevron"
                        style={{
                          transform: isOpen ? "rotate(90deg)" : undefined,
                        }}
                      />
                    </button>
                  )}
                  <DropButton
                    target={{ kind: "folder", value: entry.path }}
                    location={{
                      ...home,
                      source: entry.path,
                      includeSubfolders: showsSubfolders(entry.path),
                    }}
                    title={entry.path}
                    data-cut={isCutPath(cutPaths, entry.path) || undefined}
                    className={
                      active === entry.path
                        ? "active folder-name"
                        : "folder-name"
                    }
                    onClick={() => onSelect(entry.path)}
                    onContextMenu={(event) =>
                      onContextMenu?.(event, entry.path, {
                        expanded: isOpen,
                        toggle: () =>
                          setExpanded((old) =>
                            isOpen
                              ? old.filter((p) => p !== entry.path)
                              : [...old, entry.path],
                          ),
                        collapseAll: () => setExpanded([]),
                      })
                    }
                  >
                    <FolderSymbol id={entry.path} />
                    {entry.name}
                  </DropButton>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
