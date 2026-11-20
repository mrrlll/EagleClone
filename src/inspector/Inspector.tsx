import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { WindowControls } from "../WindowControls";
import { MultiInspector } from "../MultiInspector";
import { AssetCollections } from "../AssetCollections";
import { CollectorSources } from "../Collector";
import { FileOperations } from "../Operations";
import { MetadataEditor } from "./MetadataEditor";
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
  selection,
  selectedCount,
  contentKey,
  dropPlan,
  onPreview,
  onAssetChanged,
  onOpenCollection,
  onSearchColor,
  onError,
}: {
  /** The single selected file, or null for none or several. */
  asset: Asset | null;
  selection: Selection;
  selectedCount: number;
  /** Changes whenever the selection changes so stale edit fields are discarded. */
  contentKey: string;
  /** A move plan produced by dropping files onto a real folder. */
  dropPlan: OperationPlan | null;
  onPreview: (asset: Asset) => void;
  onAssetChanged: (asset: Asset | null) => void;
  onOpenCollection: (collection: Collection) => void;
  onSearchColor: (hex: string) => void;
  onError: (message: string) => void;
}) {
  // Panels of plugins for this kind of file (or for several files).
  const panels = useSteadyPanels(
    inspectorPlugins(useEnabledPlugins(), asset, selectedCount),
  );
  const qc = useQueryClient();
  const palette = useQuery({
    queryKey: ["assetPalette", asset?.id, asset?.thumbnail],
    queryFn: () => invoke("asset_palette", { id: asset!.id }),
    enabled: !!asset,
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
              onPreview={() => onPreview(asset)}
              onSave={async (edited) => {
                try {
                  await invoke("update_metadata", { ...edited });
                  // The selection may already have moved on, so refresh by query
                  // instead of pushing this file back as the selected one.
                  await Promise.all(
                    ["assets", "tags", "singleAsset"].map((key) =>
                      qc.invalidateQueries({ queryKey: [key] }),
                    ),
                  );
                  return true;
                } catch (e) {
                  onError(String(e));
                  return false;
                }
              }}
            />
          ) : selectedCount > 1 ? (
            <MultiInspector selection={selection} count={selectedCount} />
          ) : (
            <div className="hint">
              画像を選択すると
              <br />
              情報を確認・編集できます
            </div>
          )}
          {!!palette.data?.length && (
            <div className="inspector-palette" role="group" aria-label="代表色">
              {palette.data.map((hex, index) => (
                <button
                  key={`${hex}-${index}`}
                  type="button"
                  style={{ background: hex }}
                  aria-label={`${hex} に近い色を検索`}
                  title={`${hex}　クリックで検索・右クリックでコピー`}
                  onClick={() => onSearchColor(hex)}
                  onContextMenu={async (event) => {
                    event.preventDefault();
                    try {
                      await navigator.clipboard.writeText(hex);
                    } catch (error) {
                      onError(String(error));
                    }
                  }}
                />
              ))}
            </div>
          )}
          {asset && (
            <AssetCollections assetId={asset.id} onSelect={onOpenCollection} />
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
      <details className="original-actions">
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
