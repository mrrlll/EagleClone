import { useEffect, useRef } from "react";
import { invoke } from "../ipc";
import type { PluginInfo } from "../generated/PluginInfo";
import { pluginUrl, selectionReady, SELECTION_SENT } from "./plugins";

/**
 * A plugin page inside the main window (inspector panel, viewer). It is a
 * sandboxed frame that cannot reach the app itself: its requests come here
 * by message and go to `plugin_call` in its plugin's name, which checks the
 * plugin's permissions. Requests wait until plugins have the current
 * selection, and the page hears `selectionChanged` when it changes.
 */
export function PluginFrame({
  plugin,
  entry,
  query,
  title,
  className,
  style,
}: {
  plugin: PluginInfo;
  entry: string;
  query?: Record<string, string>;
  title: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const id = plugin.manifest.id;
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
      selectionReady()
        .then(() =>
          invoke("plugin_call", {
            plugin: id,
            call: data.call,
            args: data.args,
          }),
        )
        .then(
          (value) => reply({ value }),
          (error) => reply({ error: String(error?.message ?? error) }),
        );
    };
    const changed = () =>
      frame.current?.contentWindow?.postMessage(
        { eagleclone: "event", event: { type: "selectionChanged" } },
        "*",
      );
    window.addEventListener("message", relay);
    window.addEventListener(SELECTION_SENT, changed);
    return () => {
      window.removeEventListener("message", relay);
      window.removeEventListener(SELECTION_SENT, changed);
    };
  }, [id]);
  const search = query ? `?${new URLSearchParams(query)}` : "";
  return (
    <iframe
      ref={frame}
      className={className}
      style={style}
      title={title}
      src={pluginUrl(id, entry) + search}
      sandbox="allow-scripts allow-popups"
    />
  );
}
