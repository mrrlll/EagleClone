import { useEffect, useEffectEvent } from "react";
import { tauriEvents } from "../events";
import { useTauriEvent } from "../useTauriEvent";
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
  const onOpen = useEffectEvent(previewAsset);
  const onError = useEffectEvent(setError);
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
  useTauriEvent<{ plugin: string; text: string }>(
    tauriEvents.pluginNotify,
    ({ payload }) => notify(`${payload.plugin}: ${payload.text}`),
  );
  useTauriEvent<{ id: string }>(tauriEvents.pluginOpen, ({ payload }) =>
    invoke("get_asset", { id: payload.id }).then(onOpen, (error) =>
      onError(String(error)),
    ),
  );
  useTauriEvent<{ ids: string[] }>(tauriEvents.pluginSelect, ({ payload }) =>
    selectionStore.setState((state) => ({
      selection: { kind: "ids", ids: payload.ids },
      anchorId: payload.ids[0] ?? null,
      pending: false,
      sequence: state.sequence + 1,
    })),
  );
  useTauriEvent(tauriEvents.pluginChanged, () => qc.invalidateQueries());
  // Escape inside a viewer goes to the plugin, which hands it back.
  useTauriEvent(tauriEvents.pluginCloseViewer, closeViewer);
}
