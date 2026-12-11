import type { MenuItem } from "../../ui/ContextMenu";
import { copyText } from "../../clipboard";
import { joinWrappedLines } from "./joinWrappedLines";

/** The PDF reader's right-click menu: the selected text, then the page. */
export function pdfContextActions(
  context: { page: number; text: string },
  {
    imageActions,
    pageLabel,
    find,
    openFile,
    rotate,
    bookmarkText,
    bookmarkPage,
  }: {
    imageActions?: MenuItem[];
    pageLabel: (page: number) => string;
    /** Searches the document for the text. */
    find: (text: string) => void;
    openFile: () => void;
    rotate: (by: number) => void;
    bookmarkText?: () => void;
    bookmarkPage: () => void;
  },
): MenuItem[][] {
  return [
    context.text
      ? [
          {
            id: "copy-text",
            label: "コピー",
            icon: "copy",
            run: () => copyText(context.text),
          },
          {
            id: "copy-text-joined",
            label: "改行なしでコピー",
            icon: "copy",
            run: () => copyText(joinWrappedLines(context.text)),
          },
          {
            id: "find-text",
            label: "この語で文書内を検索",
            icon: "search",
            run: () => find(context.text),
          },
          ...(bookmarkText
            ? [
                {
                  id: "bookmark-text",
                  label: "ブックマークに追加",
                  icon: "bookmark" as const,
                  run: bookmarkText,
                },
              ]
            : []),
        ]
      : [],
    imageActions ?? [],
    [
      {
        id: "bookmark-page",
        label: "このページをブックマーク",
        icon: "bookmark",
        shortcut: "Ctrl+D",
        run: bookmarkPage,
      },
      {
        id: "copy-page",
        label: "このページ番号をコピー",
        icon: "copy",
        run: () => copyText(pageLabel(context.page)),
      },
      {
        id: "open-pdf",
        label: "外部アプリで開く",
        icon: "popout",
        run: openFile,
      },
      {
        id: "rotate-left",
        label: "左に回転",
        icon: "rotateLeft",
        shortcut: "Ctrl+[",
        run: () => rotate(-90),
      },
      {
        id: "rotate-right",
        label: "右に回転",
        icon: "refresh",
        shortcut: "Ctrl+]",
        run: () => rotate(90),
      },
    ],
  ];
}
