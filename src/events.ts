import {
  listen,
  type EventCallback,
  type UnlistenFn,
} from "@tauri-apps/api/event";

export const tauriEvents = {
  assetsChanged: "assets-changed",
  collectorUpdated: "collector-updated",
  fileDragEnd: "file-drag-end",
  jobsChanged: "jobs-changed",
  pdfReadingsChanged: "pdf-readings-changed",
  pdfBookmarksChanged: "pdf-bookmarks-changed",
  pluginChanged: "plugin-changed",
  pluginCloseViewer: "plugin-close-viewer",
  pluginInspectorFields: "plugin-inspector-fields",
  pluginNotify: "plugin-notify",
  pluginOpen: "plugin-open",
  pluginReloaded: "plugin-reloaded",
  pluginSelect: "plugin-select",
  settingsChanged: "settings-changed",
} as const;

export type TauriEventName = (typeof tauriEvents)[keyof typeof tauriEvents];

export function subscribeTauriEvent<T>(
  name: TauriEventName,
  handler: EventCallback<T>,
) {
  let stopped = false;
  let unlisten: UnlistenFn | undefined;
  const ready = listen<T>(name, (event) => {
    if (!stopped) handler(event);
  }).then((dispose) => {
    if (stopped) dispose();
    else unlisten = dispose;
  });
  return {
    ready,
    stop: () => {
      stopped = true;
      unlisten?.();
      unlisten = undefined;
    },
  };
}
