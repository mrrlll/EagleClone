import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./Icon";

/** A sidebar tree row, indented 12px per level. */
export function TreeRow({
  className,
  depth,
  style,
  children,
}: {
  className: string;
  depth: number;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={className} style={{ ...style, paddingLeft: depth * 12 }}>
      {children}
    </div>
  );
}

/** The chevron of an expandable row: right when closed, down when open. */
export function TreeChevron({ open }: { open: boolean }) {
  return (
    <Icon
      name="chevron"
      style={{ transform: open ? "rotate(90deg)" : undefined }}
    />
  );
}

/**
 * The button that opens or closes a row, or an empty space of the same width
 * when the row has nothing under it.
 */
export function TreeToggle({
  name,
  open,
  expandable,
  className,
  hideSpacer = false,
  onToggle,
}: {
  /** The row's name, for「…を展開」/「…を折りたたむ」. */
  name: string;
  open: boolean;
  expandable: boolean;
  className: string;
  /** Marks the empty space `aria-hidden`. */
  hideSpacer?: boolean;
  onToggle: () => void;
}) {
  if (!expandable)
    return (
      <span
        className="collection-toggle-spacer"
        aria-hidden={hideSpacer || undefined}
      />
    );
  return (
    <button
      aria-label={`${name}を${open ? "折りたたむ" : "展開"}`}
      aria-expanded={open}
      className={className}
      onClick={onToggle}
    >
      <TreeChevron open={open} />
    </button>
  );
}

/** A folder's name and, when counts are shown, its number of files. */
export function TreeLabel({
  name,
  count,
  showCount,
}: {
  name: string;
  count: number | undefined;
  showCount: boolean;
}) {
  return (
    <>
      <span className="collection-title">{name}</span>
      <small className="folder-count">
        {showCount && count?.toLocaleString()}
      </small>
    </>
  );
}
