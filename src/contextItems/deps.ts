import type { QueryClient } from "@tanstack/react-query";
import type { NameRequest } from "../dialogs/NameDialog";
import type { ConfirmRequest } from "../app/ConfirmDialog";
import type { FileAction, BulkEditRequest } from "../app/ContextActions";
import type { Asset } from "../generated/Asset";
import type { Collection } from "../generated/Collection";
import type { Selection } from "../generated/Selection";
import type { Source } from "../generated/Source";
import type { useEnabledPlugins } from "../plugins/plugins";

/** What the right-click menus read and the dialogs they open. */
export type ContextMenuDeps = {
  qc: QueryClient;
  plugins: ReturnType<typeof useEnabledPlugins>;
  /** The formats among several selected files. */
  pluginFormats: { data?: string[] };
  /** The selected files the pop-out viewer can show (several selected). */
  viewerIds: { data?: string[] };
  sources: { data?: Source[] };
  collections: { data?: Collection[] };
  activeCollection: Collection | null;
  source: string | null;
  recursive: boolean;
  inTrash: boolean;
  inImports: boolean;
  refresh: () => Promise<void>;
  copy: (text: string) => Promise<void>;
  setName: (request: NameRequest) => void;
  setConfirm: (request: ConfirmRequest) => void;
  setAppearance: (id: string) => void;
  setEditing: (collection: Collection) => void;
  setDeleteIntent: (intent: boolean) => void;
  onPreview: (asset: Asset) => void;
  onFolder: (path: string, recursive?: boolean) => void;
  onCollection: (collection: Collection | null) => void;
  onFileAction: (action: FileAction | null) => void;
  onRate: (rating: number, selection: Selection) => Promise<void>;
  onBulkEdit: (request: BulkEditRequest) => void;
  onTrashAction: (
    action: "trash" | "restore" | "purge",
    selection: Selection,
  ) => void;
};
