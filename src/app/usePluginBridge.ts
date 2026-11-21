import { useEffect, useEffectEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import type { createSelectionStore } from "../store";
import {
  LOCATION_SENT,
  SELECTION_SENT,
  sendingSelection,
  useEnabledPlugins,
  watchLibraryForPlugins,
} from "../plugins/plugins";
import { locationTitle, type useLibraryLocation } from "./useLibraryLocation";
import type { Asset } from "../generated/Asset";
import type { Selection } from "../generated/Selection";

type Library = ReturnType<typeof useLibraryLocation>;

export function usePluginBridge({
  plugins,
  qc,
  selection,
  pendingSelection,
  library,
  selectionStore,
  notify,
  previewAsset,
  setError,
  closeViewer,
}: {
  plugins: ReturnType<typeof useEnabledPlugins>;
  qc: QueryClient;
  selection: Selection;
  pendingSelection: boolean;
  library: Library;
  selectionStore: ReturnType<typeof createSelectionStore>;
  notify: (text: string) => void;
  previewAsset: (asset: Asset) => void;
  setError: (error: string) => void;
  closeViewer: () => void;
}) {
  const { location } = library;
  const { libraryView, source, includeSubfolders, collection, tag } = location;
  const onNotice = useEffectEvent(notify);
  const onOpen = useEffectEvent(previewAsset);
  const onError = useEffectEvent(setError);
  const onClose = useEffectEvent(closeViewer);
  const onSelect = useEffectEvent((ids: string[]) =>
    selectionStore.setState((state) => ({
      selection: { kind: "ids", ids },
      anchorId: ids[0] ?? null,
      pending: false,
      sequence: state.sequence + 1,
    })),
  );
  const hasPluginPages = plugins.some(
    (p) => p.manifest.window || p.manifest.service || p.manifest.inspector,
  );
  useEffect(() => {
    if (!hasPluginPages || pendingSelection) return;
    let sent!: () => void;
    sendingSelection(new Promise<void>((resolve) => (sent = resolve)));
    const timer = setTimeout(
      () =>
        invoke("set_plugin_selection", { selection })
          .catch(() => {})
          .finally(() => {
            sent();
            window.dispatchEvent(new Event(SELECTION_SENT));
          }),
      150,
    );
    return () => {
      clearTimeout(timer);
      sent();
    };
  }, [selection, pendingSelection, hasPluginPages]);
  useEffect(
    () => (hasPluginPages ? watchLibraryForPlugins(qc) : undefined),
    [hasPluginPages, qc],
  );
  // Plugins hear where the user is browsing (context().location).
  const pluginLocation = JSON.stringify({
    title: locationTitle(location),
    view: libraryView,
    folder: source,
    includeSubfolders,
    collection: collection && { id: collection.id, name: collection.name },
    tag,
  });
  useEffect(() => {
    if (!hasPluginPages) return;
    invoke("set_plugin_location", { location: JSON.parse(pluginLocation) })
      .then(() => window.dispatchEvent(new Event(LOCATION_SENT)))
      .catch(() => {});
  }, [pluginLocation, hasPluginPages]);
  useEffect(() => {
    const stops = [
      listen<{ plugin: string; text: string }>("plugin-notify", (e) =>
        onNotice(`${e.payload.plugin}: ${e.payload.text}`),
      ),
      listen<{ id: string }>("plugin-open", (e) =>
        invoke("get_asset", { id: e.payload.id }).then(onOpen, (error) =>
          onError(String(error)),
        ),
      ),
      listen<{ ids: string[] }>("plugin-select", (e) =>
        onSelect(e.payload.ids),
      ),
      listen("plugin-changed", () => qc.invalidateQueries()),
      // Escape inside a viewer goes to the plugin, which hands it back.
      listen("plugin-close-viewer", () => onClose()),
    ];
    return () => stops.forEach((stop) => stop.then((f) => f()));
  }, []);
}
