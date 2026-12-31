/** CodeMirror setup for text, Markdown and JSON documents. */
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { lintGutter, linter } from "@codemirror/lint";
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
} from "@codemirror/search";
import {
  EditorSelection,
  EditorState,
  type Extension,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder,
  type Command,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { livePreview, type LinkHandlers } from "./markdown/livePreview";

type DocumentFormat = "markdown" | "json" | "text";
export function documentFormat(path: string): DocumentFormat {
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  if (/\.json$/i.test(path)) return "json";
  return "text";
}

/** Wraps the selection in `mark` (or removes it when already wrapped). */
function wrap(mark: string): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    view.dispatch(
      view.state.changeByRange((range) => {
        const { from, to } = range;
        const before = view.state.sliceDoc(from - mark.length, from);
        const after = view.state.sliceDoc(to, to + mark.length);
        const n = mark.length;
        if (before === mark && after === mark)
          return {
            changes: [
              { from: from - n, to: from },
              { from: to, to: to + n },
            ],
            range: EditorSelection.range(from - n, to - n),
          };
        return {
          changes: [
            { from, insert: mark },
            { from: to, insert: mark },
          ],
          range: EditorSelection.range(from + n, to + n),
        };
      }),
    );
    return true;
  };
}

const markdownStyle = HighlightStyle.define([
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.monospace, class: "cm-md-inline-code" },
  { tag: tags.link, class: "cm-md-link-text" },
  { tag: tags.url, class: "cm-md-url" },
  { tag: [tags.processingInstruction, tags.meta], class: "cm-md-mark" },
  { tag: tags.quote, class: "cm-md-quote-text" },
]);
const codeStyle = HighlightStyle.define([
  { tag: tags.propertyName, color: "var(--code-property)" },
  { tag: tags.string, color: "var(--code-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: [tags.keyword], color: "var(--code-keyword)" },
  { tag: [tags.brace, tags.squareBracket, tags.separator], color: "var(--fg-muted)" },
]);

export const readOnlyDocument: Extension = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  EditorView.contentAttributes.of({ tabindex: "0", "aria-readonly": "true" }),
];

export function editorExtensions({
  format,
  readOnly,
  onChange,
  links,
}: {
  format: DocumentFormat;
  readOnly: boolean;
  onChange: (text: string) => void;
  links: LinkHandlers;
}): Extension {
  const common: Extension[] = [
    history(),
    drawSelection(),
    search({ top: true }),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    readOnly ? readOnlyDocument : [],
    EditorState.transactionFilter.of((transaction) =>
      transaction.docChanged && transaction.startState.readOnly ? [] : transaction,
    ),
    keymap.of([...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
    EditorView.updateListener.of((update) => {
      if (!readOnly && update.docChanged) onChange(update.state.doc.toString());
    }),
    EditorView.contentAttributes.of({
      "aria-label": "本文",
      spellcheck: "false",
    }),
  ];
  if (format === "markdown")
    return [
      markdown({ base: markdownLanguage, addKeymap: true }),
      syntaxHighlighting(markdownStyle),
      livePreview(links),
      keymap.of([
        { key: "Mod-b", run: wrap("**") },
        { key: "Mod-i", run: wrap("*") },
      ]),
      placeholder("書き始める…"),
      ...common,
    ];
  if (format === "json")
    return [
      json(),
      syntaxHighlighting(codeStyle),
      lineNumbers(),
      foldGutter(),
      lintGutter(),
      linter(jsonParseLinter(), { delay: 400 }),
      bracketMatching(),
      indentOnInput(),
      highlightActiveLine(),
      keymap.of(foldKeymap),
      ...common,
    ];
  return [lineNumbers(), highlightActiveLine(), ...common];
}
