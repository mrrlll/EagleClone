import { menuAction } from "../actions";
import { invoke } from "../ipc";
import { useFolderCovers } from "../explorer/folderCovers";
import { fileName } from "../paths";
import { queryKeys } from "../queryKeys";
import { renameFolder } from "../rename/renameStore";
import type { MenuItem } from "../ui/ContextMenu";
import type { ContextTarget } from "../app/ContextActions";
import type { ContextMenuDeps } from "./deps";

/** The right-click menu for a source folder on disk. */
export function folderMenu(
  target: Extract<ContextTarget, { kind: "folder" }>,
  deps: ContextMenuDeps,
): { title: string; groups: MenuItem[][] } {
  const {
    qc,
    sources,
    source,
    recursive,
    refresh,
    copy,
    setName,
    setConfirm,
    setAppearance,
    onFolder,
    onCollection,
  } = deps;
  const { path, controls } = target;
  const title = fileName(path) || path;
  const groups: MenuItem[][] = [
    [
      {
        id: "open",
        label: "フォルダを開く",
        icon: "folder",
        run: () => onFolder(path),
      },
      {
        id: "recursive",
        label:
          source === path && recursive
            ? "直下のファイルだけを表示"
            : "サブフォルダの内容も表示",
        icon: "library",
        run: () => onFolder(path, !(source === path && recursive)),
      },
      {
        id: "explorer",
        label: "エクスプローラーで開く",
        icon: "search",
        run: () => invoke("open_folder", { path }),
      },
    ],
    [
      {
        id: "create",
        label: "新しいサブフォルダ…",
        icon: "plus",
        run: () =>
          setName({
            title: "新しいサブフォルダ",
            value: "新しいフォルダ",
            description:
              "選んだ実フォルダの中に作成します。同名のフォルダは上書きしません。",
            submit: async (name) => {
              const result = await invoke("create_subfolder", {
                parent: path,
                name,
              });
              await qc.invalidateQueries({ queryKey: queryKeys.folders() });
              onFolder(result.path);
            },
          }),
      },
      {
        ...menuAction("rename", () => renameFolder(path)),
        icon: "edit",
      },
      {
        id: "appearance",
        label: "フォルダアイコン・カラー…",
        icon: "folder",
        run: () => setAppearance(path),
      },
      {
        id: "reset-cover",
        label: "フォルダカバーを解除",
        icon: "folder",
        disabled: !useFolderCovers.getState().covers[path],
        run: () => useFolderCovers.getState().set(path, null),
      },
      {
        id: "copy",
        label: "フォルダのパスをコピー",
        icon: "copy",
        run: () => copy(path),
      },
      {
        id: "rescan",
        label: "登録フォルダを再走査",
        icon: "refresh",
        run: async () => {
          await invoke("rescan");
          await refresh();
        },
      },
    ],
    // Only registered roots (参照元) can be unregistered.
    ...(sources.data?.some((s) => s.path === path)
      ? [
          [
            {
              id: "remove-source",
              label: "参照元から外す…",
              icon: "trash" as const,
              run: async () => {
                const plan = await invoke("source_removal", { path });
                const name = fileName(path) || path;
                setConfirm({
                  title: `「${name}」を参照元から外しますか？`,
                  message: plan.covered_by
                    ? `このフォルダは参照元「${plan.covered_by.split(/[\\/]/).at(-1)}」に含まれているため、ファイルはライブラリに残ります。参照元の登録だけを外します。`
                    : `${plan.assets.toLocaleString()} 件のファイルがライブラリから外れ、タグ・メモ・評価・フォルダへの所属も削除されます。ディスク上のファイルは削除されません。`,
                  action: "参照元から外す",
                  run: async () => {
                    await invoke("remove_source", { path });
                    // Leave the folder that is no longer registered.
                    if (
                      source &&
                      (source === path ||
                        source.startsWith(path.replace(/[\\/]$/, "") + "\\"))
                    )
                      onCollection(null);
                    // Reloading every list can take a while; the dialog
                    // closes now.
                    void refresh();
                  },
                });
              },
            },
          ],
        ]
      : []),
    ...(controls
      ? [
          [
            {
              id: "toggle",
              label: controls.expanded ? "フォルダを閉じる" : "フォルダを展開",
              icon: "chevron" as const,
              run: controls.toggle,
            },
            {
              id: "collapse",
              label: "すべてのフォルダを折りたたむ",
              icon: "folder" as const,
              run: controls.collapseAll,
            },
          ],
        ]
      : []),
  ];
  return { title, groups };
}
