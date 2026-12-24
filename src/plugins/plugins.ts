import { queryKeys } from "../queryKeys";
import { extension } from "../paths";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import type { PluginInfo } from "../generated/PluginInfo";
import type { PluginList } from "../generated/PluginList";
import type { Asset } from "../generated/Asset";

/**
 * The app's host for plugins (`plugin://` in WebView2): plugin icons, and
 * the outer pages of plugin windows. Plugin files are only on their own
 * origins (`pluginOrigin`).
 */
const PLUGIN_ORIGIN = "http://plugin.localhost";

/** A plugin's own origin, as the app serves it (FNV-1a of the id). */
function pluginOrigin(id: string) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(id))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return `http://plugin.p${hash.toString(16).padStart(16, "0")}.localhost`;
}

/** One of a plugin's pages (an `entry` of its manifest) on its own origin. */
export function pluginPageUrl(id: string, entry: string) {
  return `${pluginOrigin(id)}/${entry
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

export function pluginIconUrl(id: string) {
  return `${PLUGIN_ORIGIN}/_icon/${encodeURIComponent(id)}`;
}

/** The tabs of the plugin panel and the plugin center. */
export type PluginCategory =
  "window" | "format" | "inspector" | "service" | "dev";
export const categoryLabels: Record<PluginCategory, string> = {
  window: "ウィンドウ",
  format: "フォーマット",
  inspector: "インスペクタ",
  service: "サービス",
  dev: "開発",
};
export function inCategory(plugin: PluginInfo, category: PluginCategory) {
  const m = plugin.manifest;
  switch (category) {
    case "window":
      return !!m.window;
    case "format":
      return m.formats.length > 0;
    case "inspector":
      return !!m.inspector;
    case "service":
      return !!m.service;
    case "dev":
      return plugin.source === "dev";
  }
}

const pluginListKey = queryKeys.plugins();

export function usePlugins() {
  return useQuery({
    queryKey: pluginListKey,
    queryFn: () => invoke("list_plugins"),
    staleTime: Infinity,
  });
}

/** Enabled plugins, or none while loading. */
export function useEnabledPlugins(): PluginInfo[] {
  return usePlugins().data?.plugins.filter((p) => p.enabled) ?? [];
}

/**
 * Turning a plugin on or off, installing or removing one changes which
 * files are listed, so every list is refreshed.
 */
export function usePluginActions() {
  const qc = useQueryClient();
  const done = async (list?: PluginList) => {
    if (list) qc.setQueryData(pluginListKey, list);
    await qc.invalidateQueries();
  };
  const changed = { onSuccess: done };
  return {
    setEnabled: useMutation({
      mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
        invoke("set_plugin_enabled", { id, enabled }),
      ...changed,
    }),
    setPinned: useMutation({
      mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
        invoke("set_plugin_pinned", { id, pinned }),
      onSuccess: (list: PluginList) => qc.setQueryData(pluginListKey, list),
    }),
    install: useMutation({
      mutationFn: (path: string) => invoke("install_plugin", { path }),
      onSuccess: () => done(),
    }),
    addDev: useMutation({
      mutationFn: (path: string) => invoke("add_dev_plugin", { path }),
      onSuccess: () => done(),
    }),
    remove: useMutation({
      mutationFn: (id: string) => invoke("remove_plugin", { id }),
      ...changed,
    }),
    reload: useMutation({
      mutationFn: () => invoke("reload_plugins"),
      ...changed,
    }),
  };
}

/**
 * The selection reaches plugins a moment after it changes (App sends it to
 * the app shortly after). Frames' calls wait for it, so a panel that loads
 * for a new file never reads the previous selection.
 */
let selectionSent: Promise<void> = Promise.resolve();
export function sendingSelection(sent: Promise<void>) {
  selectionSent = sent;
}
export async function selectionReady() {
  for (let sent = selectionSent; ; sent = selectionSent) {
    await sent;
    if (sent === selectionSent) return;
  }
}
/** Fired on window once plugins have the new selection. */
export const SELECTION_SENT = "eagleclone-plugin-selection";
/** Fired on window once plugins were told where the user is browsing. */
export const LOCATION_SENT = "eagleclone-plugin-location";
/** Fired on window when files, tags or folders changed. */
export const LIBRARY_CHANGED = "eagleclone-plugin-library";

/**
 * Tells plugin pages when the library changed: whenever the app refreshes
 * its lists of files, tags or folders (after edits, scans, imports), at most
 * once every half second. Returns the stop function.
 */
export function watchLibraryForPlugins(
  qc: ReturnType<typeof useQueryClient>,
): () => void {
  const lists = new Set<string>([
    queryKeys.assets()[0],
    queryKeys.tags()[0],
    queryKeys.folders()[0],
    queryKeys.collections()[0],
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = qc.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "invalidate" ||
      !lists.has(String(event.query.queryKey[0]))
    )
      return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      window.dispatchEvent(new Event(LIBRARY_CHANGED));
      invoke("plugin_library_changed").catch(() => {});
    }, 500);
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}

/** Whether a plugin runs an outside program (its formats' thumbnails). */
export function runsPrograms(plugin: PluginInfo) {
  return plugin.manifest.formats.some((f) => f.thumbnail);
}

export function extensionOf(path: string) {
  return (extension(path) ?? path).toLowerCase();
}

/** Extensions added by enabled plugins (for the register dialog). */
export function pluginExtensions(plugins: PluginInfo[]) {
  return plugins.flatMap((p) =>
    p.manifest.formats.flatMap((f) => f.extensions),
  );
}

/** The enabled plugin that shows this file in the main area, if any. */
export function pluginViewer(plugins: PluginInfo[], asset: Asset | null) {
  if (!asset || asset.kind === "html") return null;
  const ext = extensionOf(asset.path);
  for (const plugin of plugins) {
    const format = plugin.manifest.formats.find(
      (f) => f.viewer && f.extensions.includes(ext),
    );
    if (format?.viewer) return { plugin, entry: format.viewer.entry };
  }
  return null;
}

/** Inspector panels for the selection: one file, or several if allowed. */
export function inspectorPlugins(
  plugins: PluginInfo[],
  asset: Asset | null,
  count: number,
) {
  return plugins.filter((p) => {
    const panel = p.manifest.inspector;
    if (!panel || count === 0 || asset?.kind === "html") return false;
    if (count > 1) return panel.multiSelect;
    return (
      panel.formats.length === 0 ||
      (!!asset && panel.formats.includes(extensionOf(asset.path)))
    );
  });
}
