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
import { convertFileSrc } from "@tauri-apps/api/core";
import type { LinkedAsset } from "../../generated/LinkedAsset";
import {
  isWebTarget,
  referenceResolver,
  refField,
  refKey,
  wikilinks,
  type Resolver,
} from "./references";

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
    box.disabled = view.state.readOnly;
    box.setAttribute("aria-label", this.checked ? "完了" : "未完了");
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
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

/** An image from the library, or a note saying why it is not shown. */
class ImageWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly asset: LinkedAsset | null | undefined,
    readonly alt: string,
    readonly width: number | null,
    readonly from: number,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return (
      other.target === this.target &&
      other.asset === this.asset &&
      other.alt === this.alt &&
      other.width === this.width &&
      other.from === this.from
    );
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-md-image";
    if (this.asset && this.asset.kind === "image") {
      const img = document.createElement("img");
      img.src = convertFileSrc(this.asset.id, "media");
      img.alt = this.alt || this.asset.name;
      img.title = this.asset.name;
      img.draggable = false;
      if (this.width) img.style.width = `${this.width}px`;
      else if (this.asset.width > 0) {
        // Reserve the space before it loads, so the text below does not jump.
        img.width = this.asset.width;
        img.height = this.asset.height;
      }
      wrap.appendChild(img);
    } else {
      const web = isWebTarget(this.target);
      wrap.classList.add("cm-md-image-missing");
      wrap.textContent =
        this.asset === undefined && !web
          ? "画像を探しています…"
          : web
            ? `Web上の画像は表示しません: ${this.alt || this.target}`
            : this.asset
              ? `${this.asset.name}（画像ではありません）`
              : `ライブラリに画像がありません: ${this.target}`;
      if (web) {
        wrap.classList.add("cm-md-link");
        wrap.dataset.href = this.target;
        wrap.title = "Ctrl+クリックで開く";
      }
    }
    // Clicking puts the cursor on the source, like tables.
    wrap.addEventListener("mousedown", (e) => {
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() {
    return false;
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
        } else if (name === "Image") {
          image(node, state, active.has(lineOf(node.from)), ranges);
          return false;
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
    wikilinkMarks(state, from, to, active, ranges, hide);
  }
  return Decoration.set(ranges, true);
}

function image(node: SyntaxNode, state: EditorState, active: boolean, ranges: Range<Decoration>[]) {
  const url = node.getChild("URL");
  const marks = node.getChildren("LinkMark");
  if (!url || marks.length < 2) return;
  const target = state.sliceDoc(url.from, url.to);
  const alt = state.sliceDoc(marks[0].to, marks[1].from);
  const asset = isWebTarget(target)
    ? null
    : state.field(refField).get(refKey({ kind: "path", target }));
  const widget = new ImageWidget(target, asset, alt, null, node.from);
  // While editing, the source stays and the image shows after it.
  ranges.push(
    active
      ? Decoration.widget({ widget, side: 1 }).range(node.to)
      : Decoration.replace({ widget }).range(node.from, node.to),
  );
}

const imageName = /\.(png|jpe?g|gif|webp|bmp|svg|avif|tiff?|ico|heic)$/i;

function wikilinkMarks(
  state: EditorState,
  from: number,
  to: number,
  active: Set<number>,
  ranges: Range<Decoration>[],
  hide: (from: number, to: number) => void,
) {
  const known = state.field(refField);
  for (const link of wikilinks(state, from, to)) {
    const asset = known.get(refKey({ kind: "name", target: link.target }));
    const editing = active.has(state.doc.lineAt(link.from).number);
    if (link.embed && (asset?.kind === "image" || imageName.test(link.target))) {
      const widget = new ImageWidget(link.target, asset, link.label, link.width, link.from);
      ranges.push(
        editing
          ? Decoration.widget({ widget, side: 1 }).range(link.to)
          : Decoration.replace({ widget }).range(link.from, link.to),
      );
      continue;
    }
    hide(link.from, link.labelFrom);
    hide(link.labelTo, link.to);
    if (link.labelFrom < link.labelTo)
      ranges.push(
        Decoration.mark({
          class: asset ? "cm-md-wikilink" : "cm-md-wikilink cm-md-wikilink-missing",
          attributes: asset
            ? { "data-asset": asset.id, title: `${asset.name}（Ctrl+クリックで開く）` }
            : {
                title:
                  asset === null ? `「${link.target}」はライブラリにありません` : link.target,
              },
        }).range(link.labelFrom, link.labelTo),
      );
  }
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
    const asset = isWebTarget(target)
      ? null
      : state.field(refField).get(refKey({ kind: "path", target }));
    ranges.push(
      Decoration.mark({
        class: "cm-md-link",
        attributes: asset
          ? { "data-asset": asset.id, title: `${asset.name}（Ctrl+クリックで開く）` }
          : { "data-href": target, title: `${target}（Ctrl+クリックで開く）` },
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
        update.startState.field(refField) !== update.state.field(refField) ||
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

export interface LinkHandlers {
  /** A web address. */
  openLink: (href: string) => void;
  /** A file in the library (a linked note, image or other file). */
  openAsset: (id: string) => void;
  resolve: Resolver;
}

/** Ctrl+click on a link opens it: library files in the app, web pages outside. */
function linkClicks({ openLink, openAsset }: LinkHandlers) {
  return EditorView.domEventHandlers({
    mousedown(event) {
      const link = (event.target as HTMLElement).closest<HTMLElement>(
        ".cm-md-link, .cm-md-wikilink",
      );
      if (!link || !(event.ctrlKey || event.metaKey)) return false;
      event.preventDefault();
      if (link.dataset.asset) openAsset(link.dataset.asset);
      else if (link.dataset.href && isWebTarget(link.dataset.href)) openLink(link.dataset.href);
      return true;
    },
  });
}

export function livePreview(handlers: LinkHandlers): Extension {
  return [
    refField,
    referenceResolver(handlers.resolve),
    inlinePlugin,
    tableField,
    linkClicks(handlers),
  ];
}
