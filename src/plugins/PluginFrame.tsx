import { useEffect, useRef, useState } from "react";
import { tauriEvents } from "../events";
import { useTauriEvent } from "../useTauriEvent";
import { invoke } from "../ipc";
import type { PluginInfo } from "../generated/PluginInfo";
import {
  LIBRARY_CHANGED,
  LOCATION_SENT,
  pluginPageUrl,
  selectionReady,
  SELECTION_SENT,
} from "./plugins";

/**
 * A plugin page inside the main window (inspector panel, viewer): a
 * sandboxed frame from the plugin's own origin that cannot reach the app
 * itself. (Not inside an outer page as in plugin windows: WebView2 does not
 * pass a nested frame's requests to the app.) Its requests come here by
 * message and go to `plugin_call` in its plugin's name, which checks the
 * plugin's permissions. Requests wait until plugins have the current
 * selection; the page hears `selectionChanged` and `libraryChanged`, and
 * loads again when its plugin is read again (reinstalled, edited).
 */
export function PluginFrame({
  plugin,
  active = true,
  entry,
  query,
  title,
  className,
  style,
  onPanelHeight,
}: {
  plugin: PluginInfo;
  active?: boolean;
  entry: string;
  query?: Record<string, string>;
  title: string;
  className?: string;
  style?: React.CSSProperties;
  onPanelHeight?: (height: number) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const id = plugin.manifest.id;
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const relay = (e: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || e.source !== target) return;
      const data = e.data;
      if (!data || data.eagleclone !== "call" || typeof data.call !== "string")
        return;
      const reply = (message: object) =>
        target.postMessage(
          { eagleclone: "result", id: data.id, ...message },
          "*",
        );
      if (!activeRef.current) {
        reply({ error: "ビューアーが非表示です" });
        return;
      }
      if (data.call === "ui.setPanelHeight") {
        const px = data.args?.px;
        if (!onPanelHeight || typeof px !== "number" || !Number.isFinite(px)) {
          reply({ error: "パネルの高さには有限の数値を指定してください" });
          return;
        }
        onPanelHeight(Math.max(60, Math.min(800, Math.round(px))));
        reply({ value: null });
        return;
      }
      selectionReady()
        .then(() => {
          if (!activeRef.current || frame.current?.contentWindow !== target)
            throw Error("ビューアーが非表示です");
          return invoke("plugin_call", {
            plugin: id,
            call: data.call,
            args: data.args,
          });
        })
        .then(
          (value) => reply({ value }),
          (error) => reply({ error: String(error?.message ?? error) }),
        );
    };
    const send = (type: string) => () => {
      if (!activeRef.current) return;
      frame.current?.contentWindow?.postMessage(
        { eagleclone: "event", event: { type } },
        "*",
      );
    };
    const selectionChanged = send("selectionChanged");
    const libraryChanged = send("libraryChanged");
    const locationChanged = send("locationChanged");
    window.addEventListener("message", relay);
    window.addEventListener(LOCATION_SENT, locationChanged);
    window.addEventListener(SELECTION_SENT, selectionChanged);
    window.addEventListener(LIBRARY_CHANGED, libraryChanged);
    return () => {
      window.removeEventListener("message", relay);
      window.removeEventListener(SELECTION_SENT, selectionChanged);
      window.removeEventListener(LIBRARY_CHANGED, libraryChanged);
      window.removeEventListener(LOCATION_SENT, locationChanged);
    };
  }, [id, onPanelHeight]);
  useTauriEvent<{ ids: string[] | null }>(
    tauriEvents.pluginReloaded,
    ({ payload }) => {
      if (!payload.ids || payload.ids.includes(id)) setRevision((r) => r + 1);
    },
    { scope: id },
  );
  const search = query ? `?${new URLSearchParams(query)}` : "";
  return (
    <iframe
      key={revision}
      ref={frame}
      className={className}
      style={style}
      title={title}
      src={pluginPageUrl(id, entry) + search}
      // An opaque origin: no storage or files of the plugin's own origin
      // either, and nothing of the main window's.
      sandbox="allow-scripts"
      allow={active ? undefined : "autoplay 'none'"}
    />
  );
}
