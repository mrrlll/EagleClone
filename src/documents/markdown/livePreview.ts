/**
 * Obsidian-style live preview for Markdown in CodeMirror.
 *
 * The text stays plain Markdown. Lines that the cursor is not on hide their
 * syntax marks (#, **, `, >, link brackets and URLs) and show list bullets,
 * task checkboxes, rules and tables as widgets. Moving the cursor onto a line
 * shows its marks again for editing.
 */
import { syntaxTree } from "@codemirror/language";
import {
  EditorState,
  RangeSetBuilder,
  StateField,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

/** Line numbers touched by a selection, where marks stay visible. */
function activeLines(state: EditorState) {
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    for (let n = first; n <= last; n++) lines.add(n);
  }
  return lines;
}

class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-bullet";
    span.textContent = "•";
    return span;
  }
}
class Checkbox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly at: number,
  ) {
    super();
  }
  eq(other: Checkbox) {
    return other.checked === this.checked && other.at === this.at;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", this.checked ? "完了" : "未完了");
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      // "[ ]" <-> "[x]": only the middle character changes.
      view.dispatch({
        changes: {
          from: this.at + 1,
          to: this.at + 2,
          insert: this.checked ? " " : "x",
        },
      });
    });
    return box;
  }
  ignoreEvent() {
    return false;
  }
}
class Rule extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement("span");
    hr.className = "cm-md-rule";
    return hr;
  }
}
class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source;
  }
  toDOM(view: EditorView) {
    const rows = this.source
      .split("\n")
      .filter((line) => line.trim())
      .map((line) =>
        line
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split(/(?<!\\)\|/)
          .map((cell) => cell.trim().replace(/\\\|/g, "|")),
      );
    const align = (rows[1] ?? []).map((cell) =>
      cell.startsWith(":") && cell.endsWith(":")
        ? "center"
        : cell.endsWith(":")
          ? "right"
          : "left",
    );
    const table = document.createElement("table");
    table.className = "cm-md-table";
    rows.forEach((cells, i) => {
      if (i === 1) return;
      const tr = table.insertRow();
      cells.forEach((text, c) => {
        const cell = document.createElement(i === 0 ? "th" : "td");
        cell.textContent = text.replace(/\*\*|__|`/g, "");
        cell.style.textAlign = align[c] ?? "left";
        tr.appendChild(cell);
      });
    });
    // Clicking the table puts the cursor in it, which shows the source.
    table.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return table;
  }
}

const hidden = Decoration.replace({});
const lineClass = (name: string) => Decoration.line({ class: name });

function inline(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(state);
  const ranges: Range<Decoration>[] = [];
  const lineOf = (pos: number) => state.doc.lineAt(pos).number;
  const hide = (from: number, to: number) => {
    if (from < to && !active.has(lineOf(from))) ranges.push(hidden.range(from, to));
  };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (ref) => {
        const node = ref.node;
        const name = node.name;
        if (name.startsWith("ATXHeading")) {
          const level = Number(name.slice(-1));
          ranges.push(lineClass(`cm-md-h cm-md-h${level}`).range(state.doc.lineAt(node.from).from));
        } else if (name === "SetextHeading1" || name === "SetextHeading2") {
          ranges.push(lineClass(`cm-md-h cm-md-h${name.slice(-1)}`).range(state.doc.lineAt(node.from).from));
        } else if (name === "HeaderMark") {
          // "## " including the space after it; setext underlines too.
          const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          hide(node.from, end);
        } else if (
          name === "EmphasisMark" ||
          name === "StrikethroughMark" ||
          (name === "CodeMark" && node.parent?.name === "InlineCode")
        ) {
          hide(node.from, node.to);
        } else if (name === "QuoteMark") {
          const end = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
          hide(node.from, end);
        } else if (name === "Blockquote") {
          for (let n = lineOf(node.from); n <= lineOf(node.to); n++)
            ranges.push(lineClass("cm-md-quote").range(state.doc.line(n).from));
        } else if (name === "Link") {
          linkMarks(node, hide, ranges, state);
        } else if (name === "ListMark") {
          const task = node.nextSibling?.name === "Task";
          const bullet = /[-*+]/.test(state.sliceDoc(node.from, node.to));
          if (!active.has(lineOf(node.from))) {
            if (task) hide(node.from, node.to + 1);
            else if (bullet)
              ranges.push(Decoration.replace({ widget: new Bullet() }).range(node.from, node.to));
          }
        } else if (name === "TaskMarker") {
          if (!active.has(lineOf(node.from))) {
            const checked = /x/i.test(state.sliceDoc(node.from, node.to));
            ranges.push(
              Decoration.replace({ widget: new Checkbox(checked, node.from) }).range(node.from, node.to),
            );
            if (checked) {
              const line = state.doc.lineAt(node.from);
              if (node.to + 1 < line.to)
                ranges.push(Decoration.mark({ class: "cm-md-done" }).range(node.to + 1, line.to));
            }
          }
        } else if (name === "HorizontalRule") {
          if (!active.has(lineOf(node.from)))
            ranges.push(Decoration.replace({ widget: new Rule() }).range(node.from, node.to));
        } else if (name === "FencedCode") {
          const first = lineOf(node.from);
          const last = lineOf(node.to);
          const inside = [...active].some((n) => n >= first && n <= last);
          for (let n = first; n <= last; n++) {
            const line = state.doc.line(n);
            const fence = n === first || (n === last && /^\s*(```|~~~)/.test(line.text));
            ranges.push(
              lineClass(
                fence ? (inside ? "cm-md-code cm-md-fence" : "cm-md-code cm-md-fence cm-md-fence-hidden") : "cm-md-code",
              ).range(line.from),
            );
            if (fence && !inside && line.from < line.to) ranges.push(hidden.range(line.from, line.to));
          }
          return false;
        } else if (name === "Table") {
          return false;
        }
      },
    });
  }
  return Decoration.set(ranges, true);
}

function linkMarks(
  node: SyntaxNode,
  hide: (from: number, to: number) => void,
  ranges: Range<Decoration>[],
  state: EditorState,
) {
  const marks: SyntaxNode[] = [];
  let url: SyntaxNode | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark") marks.push(child);
    if (child.name === "URL") url = child;
  }
  // [text](url): hide "[", and everything from "]" to the end.
  if (marks.length >= 2 && url) {
    const target = state.sliceDoc(url.from, url.to);
    hide(marks[0].from, marks[0].to);
    hide(marks[1].from, node.to);
    ranges.push(
      Decoration.mark({
        class: "cm-md-link",
        attributes: { "data-href": target, title: `${target}（Ctrl+クリックで開く）` },
      }).range(marks[0].to, marks[1].from),
    );
  }
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = inline(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.decorations = inline(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Tables span lines, so they are block widgets from a state field. */
function tables(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const active = activeLines(state);
  syntaxTree(state).iterate({
    enter: (ref) => {
      if (ref.name !== "Table") return;
      const first = state.doc.lineAt(ref.from);
      const last = state.doc.lineAt(ref.to);
      for (let n = first.number; n <= last.number; n++) if (active.has(n)) return false;
      builder.add(
        first.from,
        last.to,
        Decoration.replace({
          widget: new TableWidget(state.sliceDoc(first.from, last.to), first.from),
          block: true,
        }),
      );
      return false;
    },
  });
  return builder.finish();
}
const tableField = StateField.define<DecorationSet>({
  create: tables,
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
    )
      return tables(tr.state);
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Ctrl+click on a link opens it. */
function linkClicks(open: (href: string) => void) {
  return EditorView.domEventHandlers({
    mousedown(event) {
      const link = (event.target as HTMLElement).closest<HTMLElement>(".cm-md-link");
      if (!link || !(event.ctrlKey || event.metaKey)) return false;
      event.preventDefault();
      open(link.dataset.href ?? "");
      return true;
    },
  });
}

export function livePreview(open: (href: string) => void): Extension {
  return [inlinePlugin, tableField, linkClicks(open)];
}
