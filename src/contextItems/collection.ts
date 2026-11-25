import { invoke } from "../ipc";
import { useSmartFolderDialog } from "../smart/dialogStore";
import type { MenuItem } from "../ui/ContextMenu";
import type { ContextTarget } from "../app/ContextActions";
import type { ContextMenuDeps } from "./deps";

/** The right-click menu for a smart folder. */
export function smartFolderMenu(
  target: Extract<ContextTarget, { kind: "collection" }>,
  deps: ContextMenuDeps,
): { title: string; groups: MenuItem[][] } {
  const { refresh, setAppearance, setEditing, setDeleteIntent, onCollection } =
    deps;
  const c = target.collection;
  const title = c.name;
  const groups: MenuItem[][] = [
    [
      {
        id: "open",
        label: "スマートフォルダを開く",
        icon: "collection",
        run: () => onCollection(c),
      },
      {
        id: "edit",
        label: "名前と条件を編集…",
        icon: "edit",
        run: () => useSmartFolderDialog.getState().open({ collection: c }),
      },
      {
        id: "duplicate",
        label: "複製",
        icon: "copy",
        run: async () => {
          await invoke("save_collection", {
            collection: { ...c, id: "", name: c.name + " のコピー" },
          });
          await refresh();
        },
      },
    ],
    [
      {
        id: "appearance",
        label: "フォルダアイコン・カラー…",
        icon: "folder",
        run: () => setAppearance("collection:" + c.id),
      },
      {
        id: "delete",
        label: "スマートフォルダの削除…",
        icon: "trash",
        danger: true,
        run: () => {
          setDeleteIntent(true);
          setEditing(c);
        },
      },
    ],
  ];
  return { title, groups };
}

/** The right-click menu for a folder in the library (collection). */
export function collectionMenu(
  target: Extract<ContextTarget, { kind: "collection" }>,
  deps: ContextMenuDeps,
): { title: string; groups: MenuItem[][] } {
  const {
    refresh,
    setName,
    setAppearance,
    setEditing,
    setDeleteIntent,
    onCollection,
  } = deps;
  const c = target.collection;
  const title = c.name;
  const groups: MenuItem[][] = [
    [
      {
        id: "open",
        label: "フォルダを開く",
        icon: "collection",
        run: () => onCollection(c),
      },
      {
        id: "new",
        label: "新しいサブフォルダ…",
        icon: "plus",
        run: () =>
          setName({
            title: "新しいサブフォルダ",
            value: "新しいフォルダ",
            description:
              "分類用の仮想フォルダを作成します。原本は移動しません。",
            submit: async (name) => {
              const result = await invoke("save_collection", {
                collection: { id: "", name, parent_id: c.id, filter: null },
              });
              await refresh();
              onCollection(result);
            },
          }),
      },
    ],
    [
      {
        id: "appearance",
        label: "フォルダアイコン・カラー…",
        icon: "folder",
        run: () => setAppearance("collection:" + c.id),
      },
      {
        id: "edit",
        label: "名前・階層・条件を編集…",
        icon: "edit",
        run: () => {
          setDeleteIntent(false);
          setEditing(c);
        },
      },
      {
        id: "delete",
        label: "フォルダの削除…",
        icon: "trash",
        danger: true,
        run: () => {
          setDeleteIntent(true);
          setEditing(c);
        },
      },
    ],
  ];
  return { title, groups };
}
