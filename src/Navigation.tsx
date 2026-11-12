import { FolderSymbol } from "./folderAppearance";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { invoke } from "./ipc";
import type { FolderEntry } from "./generated/FolderEntry";
import type { TagEntry } from "./generated/TagEntry";
import { DropButton } from "./Dragging";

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
  const queries = useQueries({
    queries: expanded.map((path) => ({
      queryKey: ["folders", path],
      queryFn: () => invoke("list_folders", { path }),
      staleTime: 30_000,
    })),
  });
  const entries = useMemo(() => {
    const children = new Map(expanded.map((path, i) => [path, queries[i]]));
    const result: {
      path: string;
      name: string;
      depth: number;
      message?: string;
    }[] = [];
    function walk(path: string, name: string, depth: number) {
      result.push({ path, name, depth });
      const q = children.get(path);
      if (!q) return;
      if (q.isError || q.isPending)
        result.push({
          path,
          name: "",
          depth: depth + 1,
          message: q.isError ? "読込失敗 — クリックで再試行" : "読み込み中…",
        });
      else
        for (const child of q.data ?? [])
          walk(child.path, child.name, depth + 1);
    }
    for (const root of roots)
      walk(
        root.path,
        root.path.split(/[\\/]/).filter(Boolean).at(-1) ?? root.path,
        0,
      );
    return result;
  }, [roots, expanded, queries]);
  const ref = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: entries.length,
    getScrollElement: () => ref.current,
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
                    void queries[expanded.indexOf(entry.path)]?.refetch()
                  }
                >
                  {entry.message}
                </button>
              ) : (
                <>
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
                  <DropButton
                    target={{ kind: "folder", value: entry.path }}
                    title={entry.path}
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

export function TagList({
  active,
  onSelect,
}: {
  active: string | null;
  onSelect: (tag: string | null) => void;
}) {
  const [text, setText] = useState("");
  const query = useQuery({
    queryKey: ["tags"],
    queryFn: () => invoke("list_tags"),
  });
  const tags = useMemo(
    () =>
      (query.data ?? []).filter((tag) =>
        tag.name
          .normalize("NFKC")
          .toLocaleLowerCase()
          .includes(text.normalize("NFKC").toLocaleLowerCase()),
      ),
    [query.data, text],
  );
  const ref = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: tags.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 32,
    overscan: 4,
  });
  return (
    <section className="tag-navigation">
      <span className="eyebrow">タグ</span>
      <input
        aria-label="タグを絞り込む"
        placeholder="タグを絞り込む"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {active && (
        <button onClick={() => onSelect(null)}>タグ条件を解除 ×</button>
      )}
      {query.isError && (
        <button onClick={() => void query.refetch()}>
          タグの読込失敗 — 再試行
        </button>
      )}
      {query.isPending && <small>読み込み中…</small>}
      {!query.isPending && !query.isError && !tags.length && (
        <small>該当するタグはありません</small>
      )}
      <div ref={ref} className="navigation-scroll tags-scroll">
        <div style={{ height: rows.getTotalSize(), position: "relative" }}>
          {rows.getVirtualItems().map((row) => {
            const tag = tags[row.index];
            return (
              <DropButton
                target={{ kind: "tag", value: tag.name }}
                key={tag.name}
                title={tag.name}
                className={active === tag.name ? "active tag-row" : "tag-row"}
                onClick={() => onSelect(tag.name)}
                style={{
                  position: "absolute",
                  top: row.start,
                  height: row.size,
                  width: "100%",
                }}
              >
                <span># {tag.name}</span>
                <small>{tag.count.toLocaleString()}</small>
              </DropButton>
            );
          })}
        </div>
      </div>
    </section>
  );
}
