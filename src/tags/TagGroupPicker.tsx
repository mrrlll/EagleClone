import { useRef, useState } from "react";
import { useDismiss } from "../ui/useDismiss";
import { Icon } from "../ui/Icon";
import type { Tag } from "./tagSort";

/** The group header's「＋」: search and add tags to the group. */
export function TagGroupPicker({
  x,
  y,
  tags,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  tags: Tag[];
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  const query = text.normalize("NFKC").toLocaleLowerCase();
  const shown = tags
    .filter(
      (tag) =>
        !query ||
        tag.name.normalize("NFKC").toLocaleLowerCase().includes(query),
    )
    .slice(0, 200);
  return (
    <div
      ref={ref}
      className="tag-group-picker"
      role="dialog"
      aria-label="グループにタグを追加"
      style={{ left: Math.min(x, window.innerWidth - 260), top: y }}
    >
      <div className="tag-group-picker-search">
        <Icon name="search" />
        <input
          autoFocus
          aria-label="追加するタグを検索"
          placeholder="検索..."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="tag-group-picker-list">
        {shown.map((tag) => (
          <button key={tag.name} onClick={() => onPick(tag.name)}>
            <span className="group-dot" />
            <span>{tag.name}</span>
            <small>({tag.count.toLocaleString()})</small>
          </button>
        ))}
        {!shown.length && <p>追加できるタグはありません</p>}
      </div>
    </div>
  );
}
