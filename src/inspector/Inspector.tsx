import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { WindowControls } from "../WindowControls";
import { MultiInspector } from "../MultiInspector";
import { AssetCollections } from "../AssetCollections";
import { CollectorSources } from "../Collector";
import { FileOperations } from "../Operations";
import { MetadataEditor } from "./MetadataEditor";
import { plainPath } from "../format";
import { ContextMenu } from "../ContextMenu";
import type { Asset } from "../generated/Asset";
import type { Collection } from "../generated/Collection";
import type { OperationPlan } from "../generated/OperationPlan";
import type { Selection } from "../generated/Selection";
import type { PluginInfo } from "../generated/PluginInfo";
import { inspectorPlugins, useEnabledPlugins } from "../plugins/plugins";
import { PluginFrame } from "../plugins/PluginFrame";
import { PluginIcon } from "../plugins/PluginIcon";
import "../plugins/plugins.css";
import "./inspector.css";
import "../smart/smart-folder.css";

function paletteFormats(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) =>
    parseInt(hex.slice(start, start + 2), 16),
  );
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  const lightness = (max + min) / 510;
  const saturation = chroma
    ? chroma / (255 * (1 - Math.abs(2 * lightness - 1)))
    : 0;
  let hue = 0;
  if (chroma) {
    if (max === r) hue = (g - b) / chroma;
    else if (max === g) hue = 2 + (b - r) / chroma;
    else hue = 4 + (r - g) / chroma;
  }
  return {
    HEX: hex,
    RGB: "rgb(" + [r, g, b].join(", ") + ")",
    HSL:
      "hsl(" +
      Math.round((hue * 60 + 360) % 360) +
      ", " +
      Math.round(saturation * 100) +
      "%, " +
      Math.round(lightness * 100) +
      "%)",
  };
}

/**
 * Plugin panels across a change of selection: while the next file is being
 * read there is briefly no file, and dropping the panels then would load
 * their pages again. They go only when there is still none a moment later.
 */
function useSteadyPanels(found: PluginInfo[]) {
  const [kept, setKept] = useState(found);
  const ids = found.map((p) => p.manifest.id).join(",");
  useEffect(() => {
    if (found.length) {
      setKept(found);
      return;
    }
    const timer = setTimeout(() => setKept([]), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by plugin ids
  }, [ids]);
  return found.length ? found : kept;
}

export function Inspector({
  asset,
  search,
  selection,
  selectedCount,
  contentKey,
  dropPlan,
  onPreview,
  onAssetChanged,
  onOpenCollection,
  onOpenFolder,
  onRelink,
  onRemoveMissing,
  onRate,
  onSelectIds,
  onBulkEdit,
  onSearchColor,
  onError,
}: {
  /** The single selected file, or null for none or several. */
  asset: Asset | null;
  search: string;
  selection: Selection;
  selectedCount: number;
  /** Changes whenever the selection changes so stale edit fields are discarded. */
  contentKey: string;
  /** A move plan produced by dropping files onto a real folder. */
  dropPlan: OperationPlan | null;
  onPreview: (asset: Asset) => void;
  onAssetChanged: (asset: Asset | null) => void;
  onOpenCollection: (collection: Collection) => void;
  onOpenFolder: (path: string) => void;
  onRelink: (asset: Asset) => void;
  onRemoveMissing?: (asset: Asset) => void;
  onRate: (rating: number, selection: Selection) => Promise<void>;
  onSelectIds: (ids: string[]) => void;
  onBulkEdit: () => void;
  onSearchColor: (hex: string) => void;
  onError: (message: string) => void;
}) {
  // Panels of plugins for this kind of file (or for several files).
  const panels = useSteadyPanels(
    inspectorPlugins(useEnabledPlugins(), asset, selectedCount),
  );
  const qc = useQueryClient();
  const [colorMenu, setColorMenu] = useState<{
    hex: string;
    x: number;
    y: number;
    assetId: string;
  } | null>(null);
  const palette = useQuery({
    queryKey: ["assetPalette", asset?.id, asset?.thumbnail],
    queryFn: () => invoke("asset_palette", { id: asset!.id }),
    enabled: asset?.kind === "image" || asset?.kind === "video",
  });
  // The file's own sections start afresh for each selection; plugin panels
  // stay and are told the selection changed, so they do not load again.
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [contentKey]);
  return (
    <aside className="inspector">
      <div className="inspector-heading" data-tauri-drag-region="deep">
        <WindowControls onError={onError} />
      </div>
      <div className="inspector-content" ref={content}>
        <Fragment key={contentKey}>
          {asset ? (
            <MetadataEditor
              asset={asset}
              search={search}
              onPreview={() => onPreview(asset)}
              onOpenFolder={onOpenFolder}
              onError={onError}
              warning={
                asset.missing && (
                  <section
                    className="inspector-missing"
                    aria-label="リンク切れ"
                  >
                    <strong>元ファイルが見つかりません</strong>
                    <div className="inspector-path">
                      最後の場所 {plainPath(asset.path)}
                    </div>
                    <div className="file-buttons">
                      <button type="button" onClick={() => onRelink(asset)}>
                        リンク先を再指定…
                      </button>
                      {onRemoveMissing && (
                        <button
                          type="button"
                          onClick={() => onRemoveMissing(asset)}
                        >
                          ライブラリから外す…
                        </button>
                      )}
                    </div>
                  </section>
                )
              }
              folders={
                <AssetCollections
                  assetId={asset.id}
                  onSelect={onOpenCollection}
                />
              }
              palette={
                !!palette.data?.length && (
                  <div
                    className="inspector-palette"
                    role="group"
                    aria-label="代表色"
                  >
                    {palette.data.map(({ hex, weight }) => (
                      <button
                        key={hex}
                        type="button"
                        style={{ background: hex, flexGrow: weight ?? 1 }}
                        aria-label={hex + " に近い色を検索"}
                        title={
                          hex +
                          (weight != null
                            ? " (" + (weight * 100).toFixed(1) + "%)"
                            : "") +
                          "　クリックで検索・右クリックでコピー"
                        }
                        onClick={() => onSearchColor(hex)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setColorMenu({
                            hex,
                            x: event.clientX,
                            y: event.clientY,
                            assetId: asset.id,
                          });
                        }}
                      />
                    ))}
                    {colorMenu?.assetId === asset.id && (
                      <ContextMenu
                        x={colorMenu.x}
                        y={colorMenu.y}
                        title={colorMenu.hex}
                        groups={[
                          Object.entries(paletteFormats(colorMenu.hex)).map(
                            ([format, value]) => ({
                              id: format,
                              label: format + " をコピー",
                              detail: value,
                              run: () => navigator.clipboard.writeText(value),
                            }),
                          ),
                        ]}
                        onClose={() => setColorMenu(null)}
                        onError={onError}
                      />
                    )}
                  </div>
                )
              }
              onSave={async (edited) => {
                await invoke("update_metadata", { ...edited });
                // The selection can change while the write is in flight.
                void Promise.all(
                  ["assets", "tags", "singleAsset"].map((key) =>
                    qc.invalidateQueries({ queryKey: [key] }),
                  ),
                );
              }}
            />
          ) : selectedCount > 1 ? (
            <MultiInspector
              selection={selection}
              count={selectedCount}
              onRate={onRate}
              onSelectIds={onSelectIds}
              onBulkEdit={onBulkEdit}
            />
          ) : (
            <div className="hint">
              画像を選択すると
              <br />
              情報を確認・編集できます
            </div>
          )}
          <CollectorSources assetId={asset?.id ?? null} onError={onError} />
        </Fragment>
        {panels.map((plugin) => (
          <details
            key={plugin.manifest.id}
            className="plugin-inspector-panel"
            open
          >
            <summary>
              <PluginIcon plugin={plugin} size={16} />
              {plugin.manifest.name}
            </summary>
            <PluginFrame
              plugin={plugin}
              entry={plugin.manifest.inspector!.entry}
              title={plugin.manifest.name}
              className="plugin-frame"
              style={{ height: plugin.manifest.inspector!.height }}
            />
          </details>
        ))}
      </div>
      <details className="original-actions" open={asset?.missing || undefined}>
        <summary>元ファイルの操作</summary>
        <FileOperations
          externalPlan={dropPlan}
          asset={asset}
          selection={selection}
          count={selectedCount}
          onChanged={onAssetChanged}
          onError={onError}
        />
      </details>
    </aside>
  );
}
