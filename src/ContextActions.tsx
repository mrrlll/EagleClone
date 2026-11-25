import { queryKeys } from "./queryKeys";
import { copyText } from "./clipboard";
import { fileName } from "./paths";
import { menuAction } from "./actions";
import { FolderAppearancePicker } from "./FolderAppearancePicker";
import { useFolderCovers } from "./folderCovers";
import { useState } from "react";
import { NameDialog, type NameRequest } from "./NameDialog";
import { isUnder, renameAsset, renameFolder } from "./rename/renameStore";
import { collectionAncestors } from "./folderAppearance";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "./ipc";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { ConfirmDialog, type ConfirmRequest } from "./app/ConfirmDialog";
import { FileOperations } from "./Operations";
import { BulkEdit } from "./BulkEdit";
import { CollectionEditor } from "./CollectionEditor";
import { useSmartFolderDialog } from "./smart/dialogStore";
import { collectionPath } from "./collectionModel";
import type { Asset } from "./generated/Asset";
import type { Selection } from "./generated/Selection";
import type { Collection } from "./generated/Collection";
import { extensionOf, useEnabledPlugins } from "./plugins/plugins";
import { runPlugin } from "./plugins/PluginPanel";
import { CommandPalette, type PaletteItem } from "./CommandPalette";
import { flattenMenuActions } from "./menuSearch";
export type FolderControls = {
  toggle: () => void;
  collapseAll: () => void;
  expanded: boolean;
};
type FileTarget = {
  kind: "file";
  asset: Asset;
  selection: Selection;
  count: number;
};
export type ContextTarget = (
  | FileTarget
  | { kind: "folder"; path: string; controls?: FolderControls }
  | { kind: "collection"; collection: Collection }
  | { kind: "explorer"; title: string; action: MenuItem }
) & { x: number; y: number };
export type FileAction = {
  asset: Asset;
  selection: Selection;
  count: number;
  kind: "rename" | "move" | "trash" | "relink";
  token: number;
};
export type BulkEditRequest = {
  selection: Selection;
  count: number;
  token: number;
};
export function ContextActions({
  target: context,
  clipboardActions,
  palette,
  onClose,
  onPreview,
  onFolder,
  onCollection,
  onError,
  activeCollection,
  source,
  recursive,
  fileAction,
  onFileAction,
  inTrash,
  inImports,
  onTrashAction,
  onRate,
  bulk,
  onBulkEdit,
}: {
  target: ContextTarget | null;
  clipboardActions: (target: ContextTarget) => MenuItem[];
  palette: {
    file: FileTarget | null;
    actions: PaletteItem[];
    onTag: (tag: string) => void;
    onClose: () => void;
  } | null;
  onClose: () => void;
  onPreview: (asset: Asset) => void;
  onFolder: (path: string, recursive?: boolean) => void;
  onCollection: (collection: Collection | null) => void;
  onError: (message: string) => void;
  activeCollection: Collection | null;
  source: string | null;
  recursive: boolean;
  fileAction: FileAction | null;
  onFileAction: (action: FileAction | null) => void;
  /** The list is showing the in-app trash. */
  inTrash: boolean;
  /** The list is showing 「インポート」. */
  inImports: boolean;
  onRate: (rating: number, selection: Selection) => Promise<void>;
  bulk: BulkEditRequest | null;
  onBulkEdit: (request: BulkEditRequest) => void;
  onTrashAction: (
    action: "trash" | "restore" | "purge",
    selection: Selection,
  ) => void;
}) {
  const target = context ?? palette?.file ?? null;
  const qc = useQueryClient();
  const plugins = useEnabledPlugins();
  const [name, setName] = useState<NameRequest | null>(null),
    [editing, setEditing] = useState<Collection | null>(null);
  const [appearance, setAppearance] = useState<string | null>(null);
  const [deleteIntent, setDeleteIntent] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  // The formats among several selected files, for plugins that take only
  // some formats (one file's format is its own).
  const fileTarget = target?.kind === "file" ? target : null;
  const pluginFormats = useQuery({
    queryKey: queryKeys.selectionFormats(fileTarget?.selection),
    queryFn: () =>
      invoke("selection_formats", { selection: fileTarget!.selection }),
    enabled:
      !!fileTarget &&
      fileTarget.count > 1 &&
      plugins.some((p) => p.manifest.contextMenu.some((m) => m.formats.length)),
  });
  const sources = useQuery({
    queryKey: queryKeys.sources(),
    queryFn: () => invoke("sources"),
  });
  const collections = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  const paletteFolders = useQuery({
    queryKey: queryKeys.commandPaletteFolders(sources.data),
    queryFn: () => invoke("navigation_folders"),
    enabled: !!palette && sources.isSuccess,
    staleTime: 30_000,
  });
  const paletteTags = useQuery({
    queryKey: queryKeys.tags(),
    queryFn: () => invoke("list_tags"),
    enabled: !!palette,
  });
  const refresh = async () => {
    await qc.invalidateQueries();
  };
  const copy = async (text: string) => {
    if (!navigator.clipboard) throw Error("クリップボードを利用できません");
    await copyText(
      text.replaceAll("\\\\?\\UNC\\", "\\\\").replaceAll("\\\\?\\", ""),
    );
  };
  let title = "",
    groups: MenuItem[][] = [];
  if (target?.kind === "explorer") {
    title = target.title;
    groups = [[target.action]];
  } else if (target?.kind === "file") {
    const { asset, selection, count } = target;
    const single = count === 1;
    const operation = (kind: FileAction["kind"]) =>
      onFileAction({ asset, selection, count, kind, token: Date.now() });
    title = single ? asset.name : `${count.toLocaleString()} 件を選択中`;
    groups = [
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
  } else if (target?.kind === "folder") {
    const { path, controls } = target;
    title = fileName(path) || path;
    groups = [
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
                label: controls.expanded
                  ? "フォルダを閉じる"
                  : "フォルダを展開",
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
  } else if (target?.kind === "collection" && target.collection.filter) {
    const c = target.collection;
    title = c.name;
    groups = [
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
  } else if (target?.kind === "collection") {
    const c = target.collection;
    title = c.name;
    groups = [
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
  }
  return (
    <>
      {context && (
        <ContextMenu
          key={`${context.x}-${context.y}-${context.kind}`}
          x={context.x}
          y={context.y}
          title={title}
          groups={[...groups, clipboardActions(context)]}
          onClose={onClose}
          onError={onError}
        />
      )}
      {palette && (
        <CommandPalette
          items={[
            ...palette.actions,
            ...flattenMenuActions(groups.flat()),
            ...plugins
              .filter(
                (plugin) =>
                  (plugin.manifest.window || plugin.manifest.service) &&
                  (!palette.file ||
                    plugin.manifest.contextMenu.length > 0 ||
                    !plugin.manifest.window),
              )
              .map((plugin): PaletteItem => ({
                id: `plugin:${plugin.manifest.id}`,
                label: plugin.manifest.name,
                detail: "プラグイン",
                icon: "puzzle",
                run: () => runPlugin(plugin, palette.file?.selection ?? null),
              })),
            ...(collections.data ?? []).map((collection): PaletteItem => ({
              id: `collection:${collection.id}`,
              label: collectionPath(collection, collections.data ?? []),
              detail: collection.filter ? "スマートフォルダ" : "フォルダ",
              icon: "collection",
              run: () => onCollection(collection),
            })),
            ...(paletteTags.data ?? []).map(({ name }): PaletteItem => ({
              id: `tag:${name}`,
              label: name,
              detail: "タグ",
              icon: "tag",
              run: () => palette.onTag(name),
            })),
            ...(paletteFolders.data ?? []).map((path): PaletteItem => {
              const displayPath = path
                .replace(/^\\\\\?\\UNC\\/i, "\\\\")
                .replace(/^\\\\\?\\/, "");
              return {
                id: `folder:${path}`,
                label:
                  displayPath.split(/[\\/]/).filter(Boolean).at(-1) ??
                  displayPath,
                detail: displayPath,
                icon: "folder",
                run: () => onFolder(path),
              };
            }),
          ]}
          loading={
            paletteFolders.isPending ||
            paletteTags.isPending ||
            collections.isPending ||
            (!!fileTarget && pluginFormats.isFetching)
          }
          loadError={
            sources.isError ||
            paletteFolders.isError ||
            paletteTags.isError ||
            collections.isError
              ? "一部の移動先を読み込めませんでした"
              : null
          }
          onClose={palette.onClose}
          onError={onError}
        />
      )}
      {name && <NameDialog request={name} onClose={() => setName(null)} />}
      {confirm && (
        <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      )}
      {bulk && (
        <div hidden>
          <BulkEdit
            key={bulk.token}
            selection={bulk.selection}
            count={bulk.count}
            onError={onError}
            initialOpen
          />
        </div>
      )}
      {fileAction && (
        <div hidden>
          <FileOperations
            key={fileAction.token}
            asset={fileAction.asset}
            selection={fileAction.selection}
            count={fileAction.count}
            onChanged={() => void refresh()}
            onError={onError}
            externalAction={fileAction.kind}
          />
        </div>
      )}
      {appearance && (
        <FolderAppearancePicker
          id={appearance}
          descendant={(key) =>
            appearance.startsWith("collection:")
              ? collectionAncestors(
                  key.slice("collection:".length),
                  collections.data ?? [],
                ).includes(appearance)
              : !key.startsWith("collection:") && isUnder(key, appearance)
          }
          onClose={() => setAppearance(null)}
        />
      )}
      {editing && (
        <CollectionEditor
          key={editing.id}
          collection={editing}
          initialDelete={deleteIntent}
          collections={collections.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={(c) => {
            setEditing(null);
            onCollection(c);
          }}
          onDeleted={(id) => {
            setEditing(null);
            if (activeCollection?.id === id) onCollection(null);
          }}
        />
      )}
    </>
  );
}
