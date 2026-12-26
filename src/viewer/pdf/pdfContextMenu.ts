import type { MenuItem } from "../../ui/ContextMenu";
import { copyPdfText, copyText } from "../../clipboard";

/** The PDF reader's right-click menu: the selected text, then the page. */
export function pdfContextActions(
  context: { page: number; text: string },
  {
    imageActions,
    paragraphText,
    readingCopy,
    registerReading,
    pageLabel,
    find,
    openFile,
    rotate,
    bookmarkText,
    bookmarkPage,
  }: {
    imageActions?: MenuItem[];
    /** The selection with the wrapped lines joined and the paragraphs kept. */
    paragraphText: () => Promise<string>;
    readingCopy?: () => Promise<void>;
    registerReading?: () => Promise<void>;
    pageLabel: (page: number) => string;
    /** Searches the document for the text. */
    find: (text: string) => void;
    openFile?: () => void;
    rotate: (by: number) => void;
    bookmarkText?: () => void;
    bookmarkPage?: () => void;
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
            label: "段落を保ってコピー",
            icon: "copy",
            run: () => copyPdfText(paragraphText),
          },
          ...(readingCopy
            ? [
                {
                  id: "copy-text-readings",
                  label: "ふりがな付きでコピー",
                  icon: "copy" as const,
                  run: readingCopy,
                },
              ]
            : []),
          ...(registerReading
            ? [
                {
                  id: "register-reading",
                  label: "選択範囲の読みを登録",
                  run: registerReading,
                },
              ]
            : []),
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
      ...(bookmarkPage ? [{
        id: "bookmark-page",
        label: "このページをブックマーク",
        icon: "bookmark" as const,
        shortcut: "Ctrl+D",
        run: bookmarkPage,
      }] : []),
      {
        id: "copy-page",
        label: "このページ番号をコピー",
        icon: "copy",
        run: () => copyText(pageLabel(context.page)),
      },
      ...(openFile ? [{
        id: "open-pdf",
        label: "外部アプリで開く",
        icon: "popout" as const,
        run: openFile,
      }] : []),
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
