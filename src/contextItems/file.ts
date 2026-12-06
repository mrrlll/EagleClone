import { menuAction } from "../actions";
import { invoke } from "../ipc";
import { collectionPath } from "../collectionModel";
import { extensionOf } from "../plugins/plugins";
import { runPlugin } from "../plugins/PluginPanel";
import { useFolderCovers } from "../explorer/folderCovers";
import { renameAsset } from "../rename/renameStore";
import { readerKind } from "../app/readers";
import type { MenuItem } from "../ui/ContextMenu";
import type { ContextTarget, FileAction } from "../app/ContextActions";
import type { ContextMenuDeps } from "./deps";

/** From this many files, opening each in its own window asks first. */
const POPOUT_CONFIRM = 6;

/** The right-click menu for files in a list. */
export function fileMenu(
  target: Omit<Extract<ContextTarget, { kind: "file" }>, "x" | "y">,
  deps: ContextMenuDeps,
): { title: string; groups: MenuItem[][] } {
  const {
    plugins,
    pluginFormats,
    viewerIds,
    collections,
    activeCollection,
    source,
    inTrash,
    inImports,
    refresh,
    copy,
    setName,
    setConfirm,
    onPreview,
    onFileAction,
    onRate,
    onBulkEdit,
    onTrashAction,
  } = deps;
  const { asset, selection, count } = target;
  const single = count === 1;
  const operation = (kind: FileAction["kind"]) =>
    onFileAction({ asset, selection, count, kind, token: Date.now() });
  // Files the pop-out viewer can show. Several selected wait (disabled)
  // until they are known, and the item goes when none can be shown.
  const popoutIds = single
    ? readerKind(asset) && !asset.missing
      ? [asset.id]
      : []
    : (viewerIds.data ?? null);
  const popout = async (ids: string[]) => {
    for (const assetId of ids) await invoke("open_viewer_window", { assetId });
  };
  const title = single ? asset.name : `${count.toLocaleString()} 件を選択中`;
  const groups: MenuItem[][] = [
    ...(inTrash
      ? [
          [
            {
              id: "restore",
              label: "元に戻す",
              icon: "back" as const,
              run: () => onTrashAction("restore", selection),
            },
          ],
        ]
      : []),
    [
      {
        id: "preview",
        label: asset.kind === "audio" ? "音声を再生" : "プレビューを開く",
        icon: "play",
        disabled: !single,
        run: () => onPreview(asset),
      },
      ...(popoutIds?.length !== 0
        ? [
            {
              id: "popout",
              label: "別ウインドウで開く",
              paletteLabel: "選択したファイルを別ウインドウで開く",
              icon: "popout" as const,
              detail:
                popoutIds && popoutIds.length > 1
                  ? `${popoutIds.length.toLocaleString()} 個のウインドウ`
                  : undefined,
              disabled: !popoutIds,
              run: () => {
                if (!popoutIds) return;
                if (popoutIds.length < POPOUT_CONFIRM) return popout(popoutIds);
                setConfirm({
                  title: "別ウインドウで開きますか？",
                  message: `${popoutIds.length.toLocaleString()} 個のウインドウを開きます。`,
                  action: "開く",
                  run: () => popout(popoutIds),
                });
              },
            },
          ]
        : []),
      {
        id: "external",
        label: "既定のアプリで開く",
        icon: "folder",
        disabled: !single,
        run: () => invoke("open_asset", { id: asset.id, reveal: false }),
      },
      {
        id: "reveal",
        label: "エクスプローラーで表示",
        icon: "search",
        disabled: !single,
        run: () => invoke("open_asset", { id: asset.id, reveal: true }),
      },
    ],
    [
      (() => {
        // Plugins that act on files: their menu items for the selection's
        // formats and size, or a window plugin by its name. Items for some
        // formats only wait (disabled) while several files are checked.
        const formats = single
          ? [extensionOf(asset.path)]
          : (pluginFormats.data ?? null);
        const items: MenuItem[] = plugins.flatMap((plugin) => {
          const m = plugin.manifest;
          if (m.contextMenu.length)
            return m.contextMenu
              .filter(
                (item) =>
                  (item.multiSelect || single) &&
                  (item.formats.length === 0 ||
                    !formats ||
                    formats.every((f) => item.formats.includes(f))),
              )
              .map((item) => ({
                id: `${m.id}/${item.id}`,
                label:
                  m.contextMenu.length > 1
                    ? `${m.name}: ${item.label}`
                    : item.label,
                disabled: item.formats.length > 0 && !formats,
                run: () => runPlugin(plugin, selection, item.id),
              }));
          return m.window
            ? [
                {
                  id: m.id,
                  label: m.name,
                  run: () => runPlugin(plugin, selection),
                },
              ]
            : [];
        });
        return {
          id: "plugins",
          label: "プラグイン",
          icon: "puzzle" as const,
          items,
          disabled: items.length === 0,
        };
      })(),
    ],
    [
      {
        id: "assign",
        label: "フォルダに追加…",
        icon: "collection",
        items: (collections.data ?? [])
          .filter((c) => !c.filter)
          .map((c) => ({
            id: c.id,
            label: collectionPath(c, collections.data ?? []),
            icon: "collection",
            run: async () => {
              await invoke("assign_selection", {
                id: c.id,
                selection,
                remove: false,
              });
              await refresh();
            },
          })),
        disabled: !collections.data?.some((c) => !c.filter),
      },
      ...(activeCollection && !activeCollection.filter
        ? [
            {
              id: "unassign",
              label: "このフォルダから外す",
              icon: "collection" as const,
              run: async () => {
                await invoke("assign_selection", {
                  id: activeCollection.id,
                  selection,
                  remove: true,
                });
                await refresh();
              },
            },
          ]
        : []),
      ...(inImports
        ? [
            {
              id: "leave-inbox",
              label: "インポートから外す",
              icon: "download" as const,
              run: async () => {
                await invoke("leave_inbox", { selection });
                await refresh();
              },
            },
          ]
        : []),
      {
        id: "metadata",
        label: "タグ・評価・メモを編集…",
        icon: "sliders",
        run: () => onBulkEdit({ selection, count, token: Date.now() }),
      },
      {
        id: "rating",
        label: "評価",
        icon: "star",
        items: [0, 1, 2, 3, 4, 5].map((rating) => ({
          id: String(rating),
          label: rating ? "★".repeat(rating) : "評価を解除",
          icon: "star",
          shortcut: String(rating),
          run: () => onRate(rating, selection),
        })),
      },
    ],
    [
      {
        id: "folder-cover",
        label: "フォルダカバーとして設定",
        icon: "folder",
        disabled: !single || !asset.thumbnail,
        run: () => {
          const parent =
            source ??
            asset.path.slice(
              0,
              Math.max(
                asset.path.lastIndexOf("\\"),
                asset.path.lastIndexOf("/"),
              ),
            );
          useFolderCovers.getState().set(parent, asset.id);
        },
      },
      {
        id: "display-name",
        label: "表示名を変更…",
        icon: "edit",
        disabled: !single,
        run: () =>
          setName({
            title: "表示名の変更",
            value: asset.name,
            description:
              "ライブラリ内の表示名を変更します。実ファイル名は変わりません。",
            submit: async (name) => {
              await invoke("update_selection", {
                selection,
                patch: { name, note: null, tags: null, rating: null },
              });
              await refresh();
            },
          }),
      },
      {
        id: "paths",
        label: "パスをコピー",
        icon: "copy",
        run: async () => copy(await invoke("selection_paths", { selection })),
      },
      {
        id: "tags",
        label: "タグをコピー",
        icon: "tag",
        disabled: !single,
        run: () => copy(asset.tags),
      },
    ],
    [
      {
        ...menuAction("rename", () => renameAsset(asset)),
        icon: "edit",
        disabled: !single,
      },
      {
        id: "move",
        label: "元ファイルを移動…",
        icon: "folder",
        run: () => operation("move"),
      },
      ...(single && asset.missing
        ? [
            {
              id: "relink",
              label: "リンク先を再指定…",
              icon: "missing" as const,
              run: () => operation("relink"),
            },
          ]
        : []),
      inTrash
        ? {
            id: "purge",
            label: "ライブラリから完全に削除…",
            icon: "trash" as const,
            danger: true,
            run: () => onTrashAction("purge", selection),
          }
        : {
            ...menuAction("trash", () => onTrashAction("trash", selection)),
            detail: "元ファイルは元の場所に残ります",
            icon: "trash" as const,
          },
      {
        id: "trash",
        label: "元ファイルを Windows のごみ箱へ…",
        detail: "Windows 上で元ファイルを移動します",
        icon: "trash",
        danger: true,
        run: () => operation("trash"),
      },
    ],
  ];
  return { title, groups };
}
