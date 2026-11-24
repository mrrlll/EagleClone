import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Icon } from "./Icon";

export type OutlineEntry = Awaited<
  ReturnType<PDFDocumentProxy["getOutline"]>
>[number];
export type OutlineDestination = NonNullable<OutlineEntry["dest"]>;

type OutlineNode = {
  id: string;
  entry: OutlineEntry;
  level: number;
  position: number;
  size: number;
  ancestors: string[];
};

function flatten(
  entries: OutlineEntry[],
  ancestors: string[] = [],
): OutlineNode[] {
  return entries.flatMap((entry, index) => {
    const id = [...ancestors, index].join("-");
    return [
      {
        id,
        entry,
        ancestors,
        level: ancestors.length + 1,
        position: index + 1,
        size: entries.length,
      },
      ...flatten(entry.items, [...ancestors, id]),
    ];
  });
}

export function PdfOutline({
  items,
  document,
  page,
  onNavigate,
}: {
  items: OutlineEntry[];
  document: PDFDocumentProxy;
  page: number;
  onNavigate: (dest: OutlineDestination) => void;
}) {
  const tree = useRef<HTMLUListElement>(null);
  const nodes = useMemo(() => flatten(items), [items]);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [resolved, setResolved] = useState<
    { node: OutlineNode; page: number }[]
  >([]);
  const [focusId, setFocusId] = useState<string>();
  useEffect(() => {
    let active = true;
    void Promise.all(
      nodes.map(async (node) => {
        const dest = node.entry.dest;
        if (!dest) return { node, page: Infinity };
        try {
          const destination =
            typeof dest === "string"
              ? await document.getDestination(dest)
              : dest;
          const ref = destination?.[0];
          const index =
            typeof ref === "number"
              ? ref
              : ref
                ? (document.cachedPageNumber(ref) ??
                    (await document.getPageIndex(ref)) + 1) - 1
                : -1;
          return { node, page: index >= 0 ? index + 1 : Infinity };
        } catch {
          return { node, page: Infinity };
        }
      }),
    ).then((entries) => {
      if (active)
        setResolved(
          entries.sort(
            (a, b) => b.page - a.page || b.node.level - a.node.level,
          ),
        );
    });
    return () => {
      active = false;
    };
  }, [document, nodes]);
  const current = resolved.find((entry) => entry.page <= page)?.node;
  useEffect(() => {
    if (!current) return;
    setExpanded((old) => new Set([...old, ...current.ancestors]));
  }, [current]);
  const visible = nodes.filter((node) =>
    node.ancestors.every((id) => expanded.has(id)),
  );
  const selectedId = visible.some((node) => node.id === focusId)
    ? focusId
    : current && visible.includes(current)
      ? current.id
      : visible[0]?.id;
  useEffect(() => {
    if (!current || !current.ancestors.every((id) => expanded.has(id))) return;
    tree.current
      ?.querySelector('[aria-current="location"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [current, expanded]);

  function toggle(id: string, open: boolean) {
    setExpanded((old) => {
      const next = new Set(old);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  if (!items.length)
    return (
      <p className="outline-empty">このPDFにはしおりが含まれていません。</p>
    );

  return (
    <ul
      ref={tree}
      className="pdf-outline"
      role="tree"
      aria-label="PDFのアウトライン"
    >
      {visible.map((node, index) => {
        const { entry, id, level, ancestors } = node;
        const hasChildren = entry.items.length > 0;
        const open = expanded.has(id);
        function focus(next: string | undefined) {
          if (next)
            tree.current
              ?.querySelector<HTMLElement>(`[data-outline-id="${next}"]`)
              ?.focus();
        }
        return (
          <li
            key={id}
            role="treeitem"
            aria-level={level}
            aria-posinset={node.position}
            aria-setsize={node.size}
            aria-expanded={hasChildren ? open : undefined}
            aria-current={id === current?.id ? "location" : undefined}
            aria-label={entry.title}
            data-outline-id={id}
            tabIndex={selectedId === id ? 0 : -1}
            className="outline-row"
            style={{ paddingInlineStart: (level - 1) * 14 }}
            onFocus={() => setFocusId(id)}
            onKeyDown={(event) => {
              switch (event.key) {
                case "ArrowDown":
                  focus(visible[index + 1]?.id);
                  break;
                case "ArrowUp":
                  focus(visible[index - 1]?.id);
                  break;
                case "Home":
                  focus(visible[0]?.id);
                  break;
                case "End":
                  focus(visible.at(-1)?.id);
                  break;
                case "ArrowRight":
                  if (hasChildren && !open) toggle(id, true);
                  else if (hasChildren) focus(visible[index + 1]?.id);
                  break;
                case "ArrowLeft":
                  if (open) toggle(id, false);
                  else focus(ancestors.at(-1));
                  break;
                case " ":
                case "Enter":
                  if (entry.dest) onNavigate(entry.dest);
                  else if (hasChildren) toggle(id, !open);
                  break;
                default:
                  return;
              }
              event.preventDefault();
            }}
            onClick={() => {
              if (entry.dest) onNavigate(entry.dest);
              else if (hasChildren) toggle(id, !open);
            }}
          >
            {hasChildren ? (
              <span
                className="outline-toggle"
                title={open ? "折りたたむ" : "展開"}
                aria-hidden="true"
                onClick={(event) => {
                  event.stopPropagation();
                  event.currentTarget.parentElement?.focus();
                  toggle(id, !open);
                }}
              >
                <Icon
                  name="chevron"
                  style={{ transform: open ? "rotate(90deg)" : undefined }}
                />
              </span>
            ) : (
              <span className="outline-indent" />
            )}
            <span className="outline-link" title={entry.title}>
              {entry.title}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
