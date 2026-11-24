import { useState } from "react";
import { Icon } from "./Icon";
export type OutlineEntry = {
  title: string;
  dest: string | any[] | null;
  items: OutlineEntry[];
};
export function PdfOutline({
  items,
  onNavigate,
}: {
  items: OutlineEntry[];
  onNavigate: (dest: string | any[]) => void;
}) {
  return (
    <nav className="pdf-outline" aria-label="PDFのアウトライン">
      <h3>アウトライン</h3>
      {items.length ? (
        <ul>
          {items.map((entry, i) => (
            <OutlineItem key={i} entry={entry} onNavigate={onNavigate} />
          ))}
        </ul>
      ) : (
        <p className="outline-empty">このPDFにはしおりが含まれていません。</p>
      )}
    </nav>
  );
}
function OutlineItem({
  entry,
  onNavigate,
}: {
  entry: OutlineEntry;
  onNavigate: (dest: string | any[]) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <li>
      <div className="outline-row">
        {entry.items.length > 0 ? (
          <button
            className="outline-toggle"
            aria-label={`${entry.title}を${expanded ? "折りたたむ" : "展開"}`}
            title={`${entry.title}を${expanded ? "折りたたむ" : "展開"}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon
              name="chevron"
              style={{ transform: expanded ? "rotate(90deg)" : undefined }}
            />
          </button>
        ) : (
          <span className="outline-indent" />
        )}
        <button
          className="outline-link"
          title={entry.title}
          disabled={!entry.dest}
          onClick={() => entry.dest && onNavigate(entry.dest)}
        >
          {entry.title}
        </button>
      </div>
      {expanded && entry.items.length > 0 && (
        <ul>
          {entry.items.map((child, i) => (
            <OutlineItem key={i} entry={child} onNavigate={onNavigate} />
          ))}
        </ul>
      )}
    </li>
  );
}
