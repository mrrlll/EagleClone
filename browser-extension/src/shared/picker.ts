// The folder and tag chooser, shared by the popup, the options page and the
// panels shown on web pages (inside a shadow root). Plain DOM, no framework.
import { folderPath, folderTree } from "./store";
import type { CollectorCatalog, Target } from "./types";

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  ...children: (Node | string)[]
) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}
export { element as h };

export type Picker = {
  root: HTMLElement;
  value: () => Target;
  set: (target: Target) => void;
};

export function targetPicker(options: {
  catalog: CollectorCatalog;
  value: Target;
  recent?: string[];
  onChange?: (target: Target) => void;
}): Picker {
  let target: Target = {
    folders: [...options.value.folders],
    tags: [...options.value.tags],
  };
  const { catalog } = options;
  const known = new Set(catalog.folders.map((f) => f.id));
  const root = element("div", { className: "ec-picker" });
  const chosen = element("div", { className: "ec-chips" });
  const search = element("input", {
    type: "search",
    placeholder: "フォルダを検索",
  });
  search.setAttribute("aria-label", "フォルダを検索");
  const list = element("div", { className: "ec-folders" });
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-multiselectable", "true");
  list.setAttribute("aria-label", "保存先のフォルダ");
  const tags = element("div", { className: "ec-chips" });
  const tagInput = element("input", {
    type: "text",
    placeholder: "タグを追加（Enter）",
  });
  tagInput.setAttribute("aria-label", "タグを追加");
  const datalist = element("datalist", {
    id: "ec-tags-" + Math.random().toString(36).slice(2),
  });
  tagInput.setAttribute("list", datalist.id);
  for (const tag of catalog.tags.slice(0, 300))
    datalist.append(element("option", { value: tag }));

  const changed = () => {
    render();
    options.onChange?.(value());
  };
  const value = (): Target => ({
    folders: [...target.folders],
    tags: [...target.tags],
  });
  function chip(text: string, remove: () => void, label: string) {
    const button = element("button", { type: "button", textContent: "×" });
    button.setAttribute("aria-label", label);
    button.onclick = () => {
      remove();
      changed();
    };
    return element("span", { className: "ec-chip" }, text, button);
  }
  function render() {
    chosen.replaceChildren(
      ...(target.folders.length
        ? target.folders.map((id) =>
            chip(
              known.has(id)
                ? folderPath(id, catalog.folders)
                : "（不明なフォルダ）",
              () => (target.folders = target.folders.filter((f) => f !== id)),
              `${folderPath(id, catalog.folders)}を外す`,
            ),
          )
        : [
            element("span", {
              className: "ec-muted",
              textContent: "インポート（フォルダなし）",
            }),
          ]),
    );
    const query = search.value.trim().toLowerCase();
    // With only a few folders the tree already shows them all.
    const recent =
      catalog.folders.length > 8
        ? (options.recent ?? []).filter((id) => known.has(id))
        : [];
    const rows = query
      ? catalog.folders
          .filter((f) =>
            folderPath(f.id, catalog.folders).toLowerCase().includes(query),
          )
          .map((folder) => ({ folder, depth: 0 }))
      : [
          ...recent.map((id) => ({
            folder: catalog.folders.find((f) => f.id === id)!,
            depth: 0,
            recent: true,
          })),
          ...folderTree(catalog.folders),
        ];
    list.replaceChildren(
      ...rows.slice(0, 400).map((row) => {
        const selected = target.folders.includes(row.folder.id);
        const button = element(
          "button",
          { type: "button", className: "ec-folder" },
          element("span", {
            className: "ec-check",
            textContent: selected ? "✓" : "",
          }),
          element("span", {
            textContent: query
              ? folderPath(row.folder.id, catalog.folders)
              : row.folder.name,
          }),
          "recent" in row ? element("small", { textContent: "最近" }) : "",
        );
        button.style.paddingLeft = `${8 + row.depth * 14}px`;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(selected));
        button.onclick = () => {
          target.folders = selected
            ? target.folders.filter((f) => f !== row.folder.id)
            : [...target.folders, row.folder.id].slice(0, 20);
          changed();
        };
        return button;
      }),
    );
    if (!rows.length)
      list.append(
        element("p", {
          className: "ec-muted",
          textContent: catalog.folders.length
            ? "一致するフォルダはありません"
            : "フォルダはまだありません。EagleClone で作れます",
        }),
      );
    tags.replaceChildren(
      ...target.tags.map((tag) =>
        chip(
          "#" + tag,
          () => (target.tags = target.tags.filter((t) => t !== tag)),
          `タグ ${tag} を外す`,
        ),
      ),
      tagInput,
    );
  }
  function addTag() {
    const values = tagInput.value
      .split(/[,、]/)
      .map((t) => t.trim())
      .filter((t) => t && t.length <= 64);
    if (!values.length) return false;
    target.tags = [...new Set([...target.tags, ...values])].slice(0, 64);
    tagInput.value = "";
    changed();
    tagInput.focus();
    return true;
  }
  tagInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      if (addTag()) event.preventDefault();
    } else if (
      event.key === "Backspace" &&
      !tagInput.value &&
      target.tags.length
    ) {
      target.tags = target.tags.slice(0, -1);
      changed();
      tagInput.focus();
    }
  });
  tagInput.addEventListener("change", () => {
    // Picking a suggestion from the list adds it straight away.
    if (catalog.tags.includes(tagInput.value.trim())) addTag();
  });
  search.addEventListener("input", render);
  root.append(
    element("div", { className: "ec-label", textContent: "フォルダ" }),
    chosen,
    search,
    list,
    element("div", { className: "ec-label", textContent: "タグ" }),
    tags,
    datalist,
  );
  render();
  return {
    root,
    value: () => {
      addTag();
      return value();
    },
    set(next) {
      target = { folders: [...next.folders], tags: [...next.tags] };
      render();
    },
  };
}
