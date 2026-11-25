import { queryKeys } from "../queryKeys";
import { copyText } from "../clipboard";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { WindowControls } from "../WindowControls";
import { MultiInspector } from "../MultiInspector";
import { AssetCollections } from "../AssetCollections";
import { CollectorSources } from "../Collector";
import { FileOperations } from "../Operations";
import { MetadataEditor } from "./MetadataEditor";
import { plainPath } from "../paths";
import { ContextMenu } from "../ContextMenu";
import type { Asset } from "../generated/Asset";
import type { Collection } from "../generated/Collection";
import type { OperationPlan } from "../generated/OperationPlan";
import type { Selection } from "../generated/Selection";
import type { PluginInfo } from "../generated/PluginInfo";
import { inspectorPlugins, useEnabledPlugins } from "../plugins/plugins";
import { PluginFrame } from "../plugins/PluginFrame";
import { PluginIcon } from "../plugins/PluginIcon";
import { useSettings } from "../settings/settingsStore";
import { InspectorSection, InspectorSectionContext } from "./InspectorSection";
import { InspectorLayoutDialog } from "./InspectorLayoutDialog";
import { sections, visibleOrder, type InspectorField } from "./sectionOrder";
import { Icon } from "../Icon";
import {
  DocumentImages,
  InspectorAnnotations,
  PluginInfoRows,
  RecentDuplicates,
  type AnnotationTarget,
} from "./InspectorExtras";
import "../plugins/plugins.css";
import "./inspector.css";
import "../smart/smart-folder.css";

const expandedKey = "inspector_expanded";
function readExpanded(raw: string | null): Record<string, boolean> {
  try {
    const value = JSON.parse(raw ?? "{}");
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  } catch {
    return {};
  }
}

function PluginInspector({ plugin }: { plugin: PluginInfo }) {
  const [height, setHeight] = useState<number | null>(null);
  const inspector = plugin.manifest.inspector!;
  return (
    <InspectorSection
      id={"plugin:" + plugin.manifest.id}
      className="plugin-inspector-panel"
      title={
        <>
          <PluginIcon plugin={plugin} size={16} />
          {plugin.manifest.name}
        </>
      }
    >
      <PluginFrame
        plugin={plugin}
        entry={inspector.entry}
        title={plugin.manifest.name}
        className="plugin-frame"
        style={{ height: height ?? inspector.height }}
        onPanelHeight={setHeight}
      />
    </InspectorSection>
  );
}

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
  onOperationCompleted,
  onPreview,
  onAssetChanged,
  onOpenCollection,
  onOpenFolder,
  onRelink,
  onRemoveMissing,
  onRate,
  onSelectIds,
  onBulkEdit,
  focusRequest,
  onFocusList,
  inlineWindowControls,
  onOpenAnnotation,
  onSearchText,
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
  onOperationCompleted: (plan: OperationPlan) => void;
  onPreview: (asset: Asset) => void;
  onAssetChanged: (asset: Asset | null) => void;
  onOpenCollection: (collection: Collection) => void;
  onOpenFolder: (path: string) => void;
  onRelink: (asset: Asset) => void;
  onRemoveMissing?: (asset: Asset) => void;
  onRate: (rating: number, selection: Selection) => Promise<void>;
  onSelectIds: (ids: string[]) => void;
  onBulkEdit: () => void;
  focusRequest: { field: InspectorField; contentKey: string } | null;
  onFocusList: () => void;
  inlineWindowControls: boolean;
  onOpenAnnotation: (asset: Asset, target: AnnotationTarget) => void;
  onSearchText: (text: string) => void;
  onSearchColor: (hex: string) => void;
  onError: (message: string) => void;
}) {
  // Panels of plugins for this kind of file (or for several files).
  const plugins = useEnabledPlugins();
  const panels = useSteadyPanels(
    inspectorPlugins(plugins, asset, selectedCount),
  );
  const layout = useSettings((state) => state.saved.inspector);
  const entries = visibleOrder(
    [
      ...sections,
      ...plugins
        .filter((plugin) => plugin.manifest.inspector)
        .map(
          (plugin) =>
            ["plugin:" + plugin.manifest.id, plugin.manifest.name] as const,
        ),
    ],
    layout.order,
  );
  const order = entries.map(([id]) => id);
  const savedExpanded = useQuery({
    queryKey: queryKeys.inspectorExpanded(),
    queryFn: () => invoke("ui_state", { key: expandedKey }).then(readExpanded),
  });
  const [expandedOverrides, setExpandedOverrides] = useState<
    Record<string, boolean>
  >({});
  const saveExpanded = useRef(Promise.resolve());
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [reveal, setReveal] = useState<{
    field: InspectorField;
    contentKey: string;
  } | null>(null);
  const qc = useQueryClient();
  const openLinkedAsset = (id: string) => {
    void invoke("get_asset", { id }).then(onPreview, (error) =>
      onError(String(error)),
    );
  };
  const [colorMenu, setColorMenu] = useState<{
    hex: string;
    x: number;
    y: number;
    assetId: string;
  } | null>(null);
  const palette = useQuery({
    queryKey: queryKeys.assetPalette(asset?.id, asset?.thumbnail),
    queryFn: () => invoke("asset_palette", { id: asset!.id }),
    enabled: asset?.kind === "image" || asset?.kind === "video",
  });
  // The file's own sections start afresh for each selection; plugin panels
  // stay and are told the selection changed, so they do not load again.
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [contentKey]);
  useLayoutEffect(() => {
    if (focusRequest?.contentKey === contentKey) setReveal(focusRequest);
  }, [focusRequest, contentKey]);
  useLayoutEffect(() => {
    if (!reveal || reveal.contentKey !== contentKey) return;
    const selectors = {
      tags: ".tag-add",
      note: 'textarea[aria-label="メモ"]',
      name: 'input[aria-label="表示名"]',
    };
    const field = content.current?.querySelector<HTMLInputElement>(
      selectors[reveal.field],
    );
    field?.focus();
    if (reveal.field === "tags") field?.click();
    if (reveal.field === "name") field?.select();
  }, [reveal, contentKey]);
  return (
    <aside
      className="inspector"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        event.preventDefault();
        setReveal(null);
        onFocusList();
      }}
    >
      <div className="inspector-heading" data-tauri-drag-region="deep">
        <button
          type="button"
          className="inspector-layout-button"
          aria-label="表示する項目"
          title="表示する項目"
          onClick={() => setLayoutOpen(true)}
        >
          <Icon name="more" />
        </button>
        {!inlineWindowControls && <WindowControls onError={onError} />}
      </div>
      {layoutOpen && (
        <InspectorLayoutDialog
          entries={entries}
          hidden={layout.hidden}
          onClose={() => setLayoutOpen(false)}
          onSave={async (inspector) => {
            const settings = useSettings.getState();
            await settings.save({ ...settings.saved, inspector });
          }}
        />
      )}
      <InspectorSectionContext.Provider
        value={{
          order,
          hidden: layout.hidden,
          expanded: { ...savedExpanded.data, ...expandedOverrides },
          reveal: reveal?.contentKey === contentKey ? reveal.field : null,
          onToggle: (id, open, solo) => {
            setReveal(null);
            const changes = solo
              ? Object.fromEntries(order.map((key) => [key, key === id]))
              : { [id]: open };
            setExpandedOverrides((previous) => ({ ...previous, ...changes }));
            saveExpanded.current = saveExpanded.current
              .then(async () => {
                const stored = readExpanded(
                  await invoke("ui_state", { key: expandedKey }),
                );
                await invoke("save_ui_state", {
                  key: expandedKey,
                  value: JSON.stringify({ ...stored, ...changes }),
                });
              })
              .catch((error) => onError(String(error)));
          },
        }}
      >
        <div className="inspector-content" ref={content}>
          <Fragment key={contentKey}>
            {asset ? (
              <MetadataEditor
                asset={asset}
                search={search}
                pluginRows={
                  <PluginInfoRows
                    assetId={asset.id}
                    plugins={plugins}
                    onSearch={onSearchText}
                    onError={onError}
                  />
                }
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
                  <InspectorSection id="folders" title="所属フォルダ">
                    <AssetCollections
                      assetId={asset.id}
                      onSelect={onOpenCollection}
                    />
                  </InspectorSection>
                }
                palette={
                  !!palette.data?.length && (
                    <InspectorSection id="palette" title="代表色">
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
                                  run: () =>
                                    copyText(value),
                                }),
                              ),
                            ]}
                            onClose={() => setColorMenu(null)}
                            onError={onError}
                          />
                        )}
                      </div>
                    </InspectorSection>
                  )
                }
                onSave={async (edited) => {
                  await invoke("update_metadata", { ...edited });
                  // The selection can change while the write is in flight.
                  void Promise.all(
                    [queryKeys.assets(), queryKeys.tags(), queryKeys.singleAsset()].map((key) =>
                      qc.invalidateQueries({ queryKey: key }),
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
            {asset && (
              <>
                <DocumentImages asset={asset} onOpen={openLinkedAsset} />
                <InspectorAnnotations
                  asset={asset}
                  search={search}
                  onOpen={(target) => onOpenAnnotation(asset, target)}
                />
                <RecentDuplicates asset={asset} onOpen={openLinkedAsset} />
              </>
            )}
          </Fragment>
          {panels.map((plugin) => (
            <PluginInspector key={plugin.manifest.id} plugin={plugin} />
          ))}
        </div>
      </InspectorSectionContext.Provider>
      <details className="original-actions" open={asset?.missing || undefined}>
        <summary>元ファイルの操作</summary>
        <FileOperations
          externalPlan={dropPlan}
          onCompleted={onOperationCompleted}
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
