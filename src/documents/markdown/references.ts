/**
 * Library files a Markdown document points to: `![](images/a.png)`,
 * `[text](other.md)`, `[[note]]` and `![[photo.png|300]]`.
 *
 * The targets in view are resolved through the catalog (only registered
 * library files are found) and kept in a state field, so the live preview can
 * show images through `media://` and open linked notes in the app.
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { DocumentRef } from "../../generated/DocumentRef";
import type { LinkedAsset } from "../../generated/LinkedAsset";

export type Resolver = (refs: DocumentRef[]) => Promise<(LinkedAsset | null)[]>;

export const refKey = (ref: DocumentRef) => `${ref.kind}:${ref.target}`;

/** "http:", "mailto:" and the like (but not a drive letter such as "C:"). */
export const isWebTarget = (target: string) =>
  /^[a-z][a-z0-9+.-]+:/i.test(target.trim()) && !/^file:/i.test(target.trim());

export const refsLoaded = StateEffect.define<Map<string, LinkedAsset | null>>();
export const refField = StateField.define<ReadonlyMap<string, LinkedAsset | null>>({
  create: () => new Map(),
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(refsLoaded)) value = new Map([...value, ...effect.value]);
    return value;
  },
});

/** `[[target|alias]]` and `![[target]]`, outside code. */
export const wikilinkPattern = /(!?)\[\[([^[\]\n]+?)\]\]/g;
export interface Wikilink {
  from: number;
  to: number;
  embed: boolean;
  target: string;
  /** Text shown in the preview: the alias, or the name without folders. */
  label: string;
  /** `![[photo.png|300]]` sets the width. */
  width: number | null;
  /** Where the label starts and ends inside the source. */
  labelFrom: number;
  labelTo: number;
}
export function inCode(state: EditorState, pos: number) {
  for (let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent)
    if (/^(InlineCode|FencedCode|CodeBlock|CodeText)$/.test(node.name)) return true;
  return false;
}
export function wikilinks(state: EditorState, from: number, to: number): Wikilink[] {
  const found: Wikilink[] = [];
  const start = state.doc.lineAt(from).from;
  const end = state.doc.lineAt(to).to;
  const text = state.sliceDoc(start, end);
  for (const match of text.matchAll(wikilinkPattern)) {
    const at = start + match.index;
    if (inCode(state, at)) continue;
    const embed = match[1] === "!";
    const body = match[2];
    const bar = body.indexOf("|");
    const target = (bar < 0 ? body : body.slice(0, bar)).trim();
    const alias = bar < 0 ? "" : body.slice(bar + 1);
    const width = embed && /^\d+(x\d+)?$/.test(alias.trim()) ? Number(alias.split("x")[0]) : null;
    const open = at + match[1].length + 2;
    const labelFrom = alias && width === null ? open + bar + 1 : open;
    const labelTo = at + match[0].length - 2;
    const plain = target.split("#")[0].split(/[\\/]/).pop() || target;
    found.push({
      from: at,
      to: at + match[0].length,
      embed,
      target,
      label: alias && width === null ? alias : plain,
      width,
      labelFrom,
      labelTo: alias && width === null ? labelTo : open + (bar < 0 ? body.length : bar),
    });
  }
  return found;
}

/** Markdown link and image targets that may be library files. */
function pathTargets(state: EditorState, from: number, to: number, imagesOnly = false) {
  const targets: string[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      const parent = node.node.parent?.name;
      if (node.name !== "URL" || (parent !== "Image" && (imagesOnly || parent !== "Link"))) return;
      const target = state.sliceDoc(node.from, node.to);
      if (!isWebTarget(target) && !target.startsWith("#")) targets.push(target);
    },
  });
  return targets;
}

export function documentImageRefs(text: string): DocumentRef[] {
  const state = EditorState.create({ doc: text, extensions: [markdown()] });
  ensureSyntaxTree(state, state.doc.length, 500);
  const refs = new Map<string, DocumentRef>();
  for (const target of pathTargets(state, 0, state.doc.length, true)) {
    const ref = { kind: "path", target } as const;
    refs.set(refKey(ref), ref);
  }
  for (const link of wikilinks(state, 0, state.doc.length)) {
    if (!link.embed) continue;
    const ref = { kind: "name", target: link.target } as const;
    refs.set(refKey(ref), ref);
  }
  return [...refs.values()];
}

/** Looks up the references in view that are not known yet. */
export function referenceResolver(resolve: Resolver) {
  return ViewPlugin.fromClass(
    class {
      pending = new Set<string>();
      timer = 0;
      dead = false;
      constructor(readonly view: EditorView) {
        this.schedule();
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.schedule();
      }
      destroy() {
        this.dead = true;
        window.clearTimeout(this.timer);
      }
      schedule() {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.run(), 150);
      }
      async run() {
        const known = this.view.state.field(refField);
        const wanted = new Map<string, DocumentRef>();
        for (const { from, to } of this.view.visibleRanges) {
          for (const target of pathTargets(this.view.state, from, to))
            wanted.set(refKey({ kind: "path", target }), { kind: "path", target });
          for (const link of wikilinks(this.view.state, from, to)) {
            const ref: DocumentRef = { kind: "name", target: link.target };
            wanted.set(refKey(ref), ref);
          }
        }
        const refs = [...wanted.entries()]
          .filter(([key]) => !known.has(key) && !this.pending.has(key))
          .map(([, ref]) => ref);
        if (!refs.length) return;
        const keys = refs.map(refKey);
        keys.forEach((key) => this.pending.add(key));
        try {
          const results = await resolve(refs);
          if (this.dead) return;
          this.view.dispatch({
            effects: refsLoaded.of(new Map(keys.map((key, i) => [key, results[i] ?? null]))),
          });
        } catch {
          // Shown as not found; editing goes on.
        } finally {
          keys.forEach((key) => this.pending.delete(key));
        }
      }
    },
  );
}
