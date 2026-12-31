import { queryKeys } from "../queryKeys";
import { copyText } from "../clipboard";
import { FolderAppearancePicker } from "../dialogs/FolderAppearancePicker";
import { useState } from "react";
import { NameDialog, type NameRequest } from "../dialogs/NameDialog";
import { isUnder } from "../rename/renameStore";
import { collectionAncestors } from "../explorer/folderAppearance";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog";
import { FileOperations } from "../dialogs/Operations";
import { BulkEdit } from "../dialogs/BulkEdit";
import { CollectionEditor } from "../dialogs/CollectionEditor";
import { collectionPath } from "../collectionModel";
import type { Asset } from "../generated/Asset";
import type { Selection } from "../generated/Selection";
import type { Collection } from "../generated/Collection";
import { useEnabledPlugins } from "../plugins/plugins";
import { runPlugin } from "../plugins/PluginPanel";
import { CommandPalette, type PaletteItem } from "../ui/CommandPalette";
import { flattenMenuActions } from "../ui/menuSearch";
import type { ContextMenuDeps } from "../contextItems/deps";
import { fileMenu } from "../contextItems/file";
import { folderMenu } from "../contextItems/folder";
import { collectionMenu, smartFolderMenu } from "../contextItems/collection";
import { home, type LibraryLocation } from "./useLibraryLocation";
import { showsSubfolders } from "../explorer/folderSubfolders";
import type { ReaderOrigin } from "./readerTabs";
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
  readerOrigin?: ReaderOrigin;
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
  onReaderTab,
  onLocationTab,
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
  onReaderTab?: (selection: Selection, origin?: ReaderOrigin) => Promise<void>;
  onLocationTab?: (location: LibraryLocation) => void;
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
  const viewerIds = useQuery({
    queryKey: queryKeys.selectionViewerIds(fileTarget?.selection),
    queryFn: () =>
      invoke("selection_viewer_ids", { selection: fileTarget!.selection }),
    enabled: !!fileTarget && fileTarget.count > 1,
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
  const deps: ContextMenuDeps = {
    qc,
    plugins,
    pluginFormats,
    viewerIds,
    sources,
    collections,
    activeCollection,
    source,
    recursive,
    inTrash,
    inImports,
    refresh,
    copy,
    setName,
    setConfirm,
    setAppearance,
    setEditing,
    setDeleteIntent,
    onPreview,
    onFolder,
    onCollection,
    onFileAction,
    onRate,
    onBulkEdit,
    onTrashAction,
  };
  let title = "",
    groups: MenuItem[][] = [];
  if (target?.kind === "explorer") {
    title = target.title;
    groups = [[target.action]];
  } else if (target?.kind === "file") {
    ({ title, groups } = fileMenu(target, deps));
  } else if (target?.kind === "folder") {
    ({ title, groups } = folderMenu(target, deps));
  } else if (target?.kind === "collection" && target.collection.filter) {
    ({ title, groups } = smartFolderMenu(target, deps));
  } else if (target?.kind === "collection") {
    ({ title, groups } = collectionMenu(target, deps));
  }
  if (target?.kind === "file" && onReaderTab && !inTrash) {
    groups = [[{
      id: "open-reader-tab",
      label: "新しいタブで開く",
      disabled: target.count === 1 && target.asset.missing,
      run: () => onReaderTab(target.selection, target.readerOrigin),
    }], ...groups];
  }
  if (onLocationTab && (target?.kind === "folder" || target?.kind === "collection")) {
    const location = target.kind === "folder"
      ? { ...home, source: target.path, includeSubfolders: showsSubfolders(target.path) }
      : { ...home, collection: target.collection };
    groups = [[{
      id: "open-location-tab",
      label: "新しい一覧タブで開く",
      run: () => onLocationTab(location),
    }], ...groups];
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
            (!!fileTarget && (pluginFormats.isFetching || viewerIds.isFetching))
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
            if (activeCollection?.id !== c.id) onCollection(c);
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
