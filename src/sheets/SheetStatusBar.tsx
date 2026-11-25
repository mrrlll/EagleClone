import { Tabs } from "../ui/Tabs";
import type { SheetInfo } from "../generated/SheetInfo";
import type { summarize } from "./layout";

/** Under the grid: the sheet tabs, then the selection's average, sum, count. */
export function SheetStatusBar({
  sheets,
  sheet,
  summary,
  onSheet,
}: {
  sheets: SheetInfo[];
  sheet: number;
  summary: ReturnType<typeof summarize> | null;
  onSheet: (index: number) => void;
}) {
  return (
    <div className="sheet-status">
      <Tabs
        className="sheet-tabs"
        label="シート"
        value={sheet}
        onChange={onSheet}
        items={sheets.flatMap((s, index) =>
          s.hidden ? [] : [{ id: index, label: s.name }],
        )}
      />
      <span className="toolbar-spacer" />
      {summary && summary.count > 0 && (
        <small className="sheet-summary">
          {summary.numbers > 0 && (
            <>
              平均: {Number(summary.average.toFixed(6)).toLocaleString()}　合計:{" "}
              {Number(summary.sum.toFixed(6)).toLocaleString()}
            </>
          )}
          データの個数: {summary.count}
        </small>
      )}
    </div>
  );
}
