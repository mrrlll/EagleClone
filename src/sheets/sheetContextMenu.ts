import type { MenuItem } from "../ui/ContextMenu";
import type { Structure } from "../generated/Structure";
import type { Area } from "./layout";

/** The cell menu: editing and rows/columns for an editable sheet, else copy. */
export function sheetContextItems(
  editable: boolean,
  selection: Area,
  {
    copy,
    paste,
    clear,
    restructure,
  }: {
    copy: () => void | Promise<void>;
    paste: () => void | Promise<void>;
    clear: () => void | Promise<void>;
    restructure: (change: Structure) => void | Promise<void>;
  },
): MenuItem[][] {
  return editable
    ? [
        [
          { id: "copy", label: "コピー", shortcut: "Ctrl+C", run: copy },
          { id: "paste", label: "貼り付け", shortcut: "Ctrl+V", run: paste },
          { id: "clear", label: "内容を消去", shortcut: "Delete", run: clear },
        ],
        [
          {
            id: "row-above",
            label: "上に行を挿入",
            run: () =>
              restructure({ kind: "insert_rows", at: selection.top, count: 1 }),
          },
          {
            id: "row-below",
            label: "下に行を挿入",
            run: () =>
              restructure({
                kind: "insert_rows",
                at: selection.bottom + 1,
                count: 1,
              }),
          },
          {
            id: "column-left",
            label: "左に列を挿入",
            run: () =>
              restructure({
                kind: "insert_columns",
                at: selection.left,
                count: 1,
              }),
          },
          {
            id: "column-right",
            label: "右に列を挿入",
            run: () =>
              restructure({
                kind: "insert_columns",
                at: selection.right + 1,
                count: 1,
              }),
          },
        ],
        [
          {
            id: "delete-rows",
            label:
              selection.bottom > selection.top
                ? `${selection.bottom - selection.top + 1} 行を削除`
                : "行を削除",
            danger: true,
            run: () =>
              restructure({
                kind: "delete_rows",
                at: selection.top,
                count: selection.bottom - selection.top + 1,
              }),
          },
          {
            id: "delete-columns",
            label:
              selection.right > selection.left
                ? `${selection.right - selection.left + 1} 列を削除`
                : "列を削除",
            danger: true,
            run: () =>
              restructure({
                kind: "delete_columns",
                at: selection.left,
                count: selection.right - selection.left + 1,
              }),
          },
        ],
      ]
    : [[{ id: "copy", label: "コピー", shortcut: "Ctrl+C", run: copy }]];
}
