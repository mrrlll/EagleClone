import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { isCommandPaletteShortcut } from "../CommandPalette";
import { invoke } from "../ipc";
import type { PluginInfo } from "../generated/PluginInfo";
import type { Selection } from "../generated/Selection";
import { PluginIcon } from "./PluginIcon";
import { usePluginCenter } from "./pluginCenterStore";
import {
  categoryLabels,
  inCategory,
  useEnabledPlugins,
  usePluginActions,
  type PluginCategory,
} from "./plugins";
import "./plugins.css";

const tabs: PluginCategory[] = [
  "window",
  "format",
  "inspector",
  "service",
  "dev",
];

/** Opens a window plugin (or tells a service) on the current selection. */
export function runPlugin(
  plugin: PluginInfo,
  selection: Selection | null,
  menu: string | null = null,
) {
  return invoke("run_plugin", { id: plugin.manifest.id, menu, selection });
}

const runnable = (p: PluginInfo) => !!(p.manifest.window || p.manifest.service);

/**
 * The toolbar's plugin button and pinned plugins: a panel listing the
 * enabled plugins by kind, as in Eagle, with the plugin center below.
 */
export function PluginToolbar({
  selection,
  onError,
}: {
  selection: Selection | null;
  onError: (message: string) => void;
}) {
  const plugins = useEnabledPlugins();
  const { setPinned } = usePluginActions();
  const center = usePluginCenter();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PluginCategory>("window");
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (isCommandPaletteShortcut(e)) {
        setOpen(false);
        return;
      }
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const run = (plugin: PluginInfo) => {
    if (!runnable(plugin)) {
      center.show(tab);
      setOpen(false);
      return;
    }
    setOpen(false);
    runPlugin(plugin, selection).catch((e) => onError(String(e)));
  };
  const needle = query.trim().toLowerCase();
  const shown = plugins.filter(
    (p) =>
      inCategory(p, tab) &&
      (!needle ||
        p.manifest.name.toLowerCase().includes(needle) ||
        p.manifest.description.toLowerCase().includes(needle)),
  );
  const pinned = plugins.filter((p) => p.pinned && runnable(p));
  return (
    <div className="plugin-toolbar" ref={root}>
      {pinned.map((plugin) => (
        <button
          key={plugin.manifest.id}
          className="pinned-plugin"
          aria-label={plugin.manifest.name}
          title={plugin.manifest.name}
          onClick={() => run(plugin)}
        >
          <PluginIcon plugin={plugin} size={18} />
        </button>
      ))}
      <button
        aria-label="プラグイン"
        title="プラグイン"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="puzzle" />
      </button>
      {open && (
        <div className="plugin-panel" role="dialog" aria-label="プラグイン">
          <div className="plugin-panel-search">
            <Icon name="search" />
            <input
              autoFocus
              aria-label="プラグインを検索"
              placeholder="プラグインを検索..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button aria-label="閉じる" onClick={() => setOpen(false)}>
              <Icon name="close" />
            </button>
          </div>
          <div className="plugin-tabs" role="tablist">
            {tabs.map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
              >
                {categoryLabels[t]}
              </button>
            ))}
          </div>
          <ul className="plugin-panel-list">
            {shown.map((plugin) => (
              <li key={plugin.manifest.id}>
                <button
                  className="plugin-panel-run"
                  title={plugin.manifest.description || plugin.manifest.name}
                  onClick={() => run(plugin)}
                >
                  <PluginIcon plugin={plugin} size={22} />
                  <span>{plugin.manifest.name}</span>
                </button>
                {runnable(plugin) && (
                  <button
                    className={
                      plugin.pinned ? "plugin-pin pinned" : "plugin-pin"
                    }
                    aria-label={
                      plugin.pinned
                        ? `${plugin.manifest.name}のピン留めを外す`
                        : `${plugin.manifest.name}をツールバーにピン留め`
                    }
                    title={
                      plugin.pinned ? "ピン留めを外す" : "ツールバーにピン留め"
                    }
                    aria-pressed={plugin.pinned}
                    onClick={() =>
                      setPinned.mutate(
                        { id: plugin.manifest.id, pinned: !plugin.pinned },
                        { onError: (e) => onError(String(e)) },
                      )
                    }
                  >
                    <Icon name="pin" />
                  </button>
                )}
                <button
                  className="plugin-more"
                  aria-label={`${plugin.manifest.name}をプラグインセンターで表示`}
                  title="プラグインセンターで表示"
                  onClick={() => {
                    setOpen(false);
                    center.show(tab);
                  }}
                >
                  <Icon name="more" />
                </button>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="plugin-panel-empty">
                {needle
                  ? "一致するプラグインはありません"
                  : `${categoryLabels[tab]}のプラグインはありません`}
              </li>
            )}
          </ul>
          <div className="plugin-panel-foot">
            <button
              onClick={() => {
                setOpen(false);
                center.show("all");
              }}
            >
              <Icon name="download" />
              プラグインセンター
            </button>
            <button
              onClick={() => {
                setOpen(false);
                center.show("dev");
              }}
            >
              <Icon name="code" />
              開発者オプション...
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
