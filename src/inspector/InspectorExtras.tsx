import { queryKeys } from "../queryKeys";
import { useState } from "react";
import { tauriEvents } from "../events";
import { useTauriEvent } from "../useTauriEvent";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import type { Asset } from "../generated/Asset";
import type { AnnotationShape } from "../generated/AnnotationShape";
import type { PluginInfo } from "../generated/PluginInfo";
import { invoke } from "../ipc";
import { matchExcerpt } from "../explorer/assetMatches";
import { InspectorSection } from "./InspectorSection";

export type AnnotationTarget = {
  assetId: string;
  layerId: string;
  shapeId: string;
};
type PluginField = {
  label: string;
  value: string;
  copy?: boolean;
  search?: boolean;
};
type PluginFieldsEvent = {
  pluginId: string;
  assetId: string;
  fields: PluginField[];
};

export function PluginInfoRows({
  assetId,
  plugins,
  onSearch,
  onError,
}: {
  assetId: string;
  plugins: PluginInfo[];
  onSearch: (text: string) => void;
  onError: (error: string) => void;
}) {
  const [byPlugin, setByPlugin] = useState<Record<string, PluginField[]>>({});
  useTauriEvent<PluginFieldsEvent>(
    tauriEvents.pluginInspectorFields,
    ({ payload }) => {
      if (payload.assetId === assetId)
        setByPlugin((current) => ({
          ...current,
          [payload.pluginId]: payload.fields,
        }));
    },
    { scope: assetId },
  );
  return plugins.flatMap((plugin) => {
    const { id, name } = plugin.manifest;
    return (byPlugin[id] ?? []).map(({ label, value, search, copy }, index) => (
      <div
        className="inspector-info-row inspector-plugin-info"
        key={id + ":" + index}
      >
        <dt title={name}>{label}</dt>
        <dd>
          {value}
          <span className="plugin-field-actions">
            {copy && (
              <button
                type="button"
                aria-label={label + "をコピー"}
                onClick={() =>
                  void navigator.clipboard
                    .writeText(value)
                    .catch((error) => onError(String(error)))
                }
              >
                コピー
              </button>
            )}
            {search && (
              <button
                type="button"
                aria-label={label + "で検索"}
                onClick={() => onSearch(value)}
              >
                検索
              </button>
            )}
          </span>
        </dd>
      </div>
    ));
  });
}

async function readLinks(id: string) {
  const [file, { documentImageRefs }] = await Promise.all([
    invoke("read_text_file", { id }),
    import("../documents/markdown/references"),
  ]);
  const refs = documentImageRefs(file.text);
  const items = [];
  for (let start = 0; start < refs.length; start += 100) {
    items.push(
      ...(await invoke("resolve_document_refs", {
        id,
        refs: refs.slice(start, start + 100),
      })),
    );
  }
  const images = new Map(
    items.flatMap((item) =>
      item?.kind === "image" ? [[item.id, item] as const] : [],
    ),
  );
  const thumbnails = new Map<string, string | null>();
  const ids = [...images.keys()];
  for (let start = 0; start < ids.length; start += 250) {
    for (const item of await invoke("thumbnail_updates", {
      ids: ids.slice(start, start + 250),
    }))
      thumbnails.set(item.id, item.thumbnail);
  }
  return [...images.values()].map((item) => ({
    ...item,
    thumbnail: thumbnails.get(item.id),
  }));
}

export function DocumentImages({
  asset,
  onOpen,
}: {
  asset: Asset;
  onOpen: (id: string) => void;
}) {
  if (
    asset.missing ||
    asset.kind !== "document" ||
    !/\.(md|markdown)$/i.test(asset.path)
  )
    return null;
  return (
    <InspectorSection id="links" title="参照画像" startClosed>
      {(open) => <Images asset={asset} enabled={open} onOpen={onOpen} />}
    </InspectorSection>
  );
}

function Images({
  asset,
  enabled,
  onOpen,
}: {
  asset: Asset;
  enabled: boolean;
  onOpen: (id: string) => void;
}) {
  const query = useQuery({
    queryKey: queryKeys.inspectorDocumentImages(asset.id, asset.modified_ms),
    queryFn: () => readLinks(asset.id),
    enabled,
    retry: false,
  });
  if (query.isLoading) return <p role="status">読み込み中…</p>;
  if (query.isError)
    return <p role="alert">参照画像を読み込めませんでした。</p>;
  if (query.data?.length === 0) return <p>登録済みの参照画像はありません。</p>;
  return (
    <ul className="inspector-linked-assets">
      {query.data?.map((item) => (
        <li key={item.id}>
          <button type="button" onClick={() => onOpen(item.id)}>
            {item.thumbnail && (
              <img src={convertFileSrc(item.thumbnail)} alt="" loading="lazy" />
            )}
            {item.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

function annotationText(shape: AnnotationShape) {
  if (shape.geometry.kind === "label") return shape.geometry.text;
  return shape.geometry.kind === "rectangle" ? "長方形" : "フリーハンド";
}

export function InspectorAnnotations({
  asset,
  search,
  onOpen,
}: {
  asset: Asset;
  search: string;
  onOpen: (target: AnnotationTarget) => void;
}) {
  const [limit, setLimit] = useState(1);
  const supported =
    asset.kind === "image" && !asset.missing && !/\.pdf$/i.test(asset.path);
  const header = useQuery({
    queryKey: queryKeys.inspectorAnnotations(asset.id, asset.modified_ms, limit),
    queryFn: async () => {
      const initial = await invoke("annotation_layers", {
        assetId: asset.id,
        offset: 0,
      });
      const layers = [...initial.layers];
      for (
        let page = 1;
        page < limit && layers.length < initial.total;
        page++
      ) {
        const next = await invoke("annotation_layers", {
          assetId: asset.id,
          offset: layers.length,
        });
        if (!next.layers.length) break;
        layers.push(...next.layers);
      }
      return { layers, total: initial.total };
    },
    enabled: supported,
    retry: false,
  });
  if (!header.data?.layers.length) return null;
  return (
    <InspectorSection
      id="annotations"
      title={"注釈レイヤー " + header.data.total + " 件"}
      startClosed={!asset.annotation_match}
    >
      {(open) => (
        <>
          {header.data.layers.map((layer) => (
            <AnnotationItems
              key={layer.id}
              assetId={asset.id}
              layerId={layer.id}
              revision={layer.revision}
              search={search}
              enabled={open}
              onOpen={onOpen}
            />
          ))}
          {header.data.layers.length < header.data.total && (
            <button
              type="button"
              disabled={header.isFetching}
              onClick={() => setLimit(limit + 1)}
            >
              さらに表示
            </button>
          )}
        </>
      )}
    </InspectorSection>
  );
}

function AnnotationItems({
  assetId,
  layerId,
  revision,
  search,
  enabled,
  onOpen,
}: {
  assetId: string;
  layerId: string;
  revision: number;
  search: string;
  enabled: boolean;
  onOpen: (target: AnnotationTarget) => void;
}) {
  const layer = useQuery({
    queryKey: queryKeys.inspectorAnnotationLayer(assetId, layerId, revision),
    queryFn: () => invoke("annotation_layer", { assetId, id: layerId }),
    enabled,
    retry: false,
  });
  if (layer.isError) return <p role="alert">注釈を読み込めませんでした。</p>;
  if (!layer.data) return null;
  return (
    <>
      <h4>{layer.data.name}</h4>
      <ul className="inspector-linked-assets">
        {layer.data.shapes.map((shape) => {
          const text = annotationText(shape);
          const hit =
            search && shape.geometry.kind === "label"
              ? matchExcerpt(text, search)
              : null;
          return (
            <li key={shape.id}>
              <button
                type="button"
                className={hit ? "inspector-match" : undefined}
                onClick={() => onOpen({ assetId, layerId, shapeId: shape.id })}
              >
                {hit ? (
                  <>
                    <small>注釈</small>{" "}
                    {hit.map(({ text, match }, index) =>
                      match ? <mark key={index}>{text}</mark> : text,
                    )}
                  </>
                ) : (
                  text
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function RecentDuplicates({
  asset,
  onOpen,
}: {
  asset: Asset;
  onOpen: (id: string) => void;
}) {
  const duplicates = useQuery({
    queryKey: queryKeys.inspectorDuplicates(asset.id, asset.modified_ms),
    queryFn: () => invoke("recent_duplicates", { id: asset.id }),
    enabled: !asset.missing,
  });
  const others = duplicates.data?.filter((item) => item.id !== asset.id);
  if (!others?.length) return null;
  return (
    <InspectorSection
      id="duplicates"
      title={"同じ内容のファイル " + others.length + " 件"}
      startClosed
    >
      <p>今回の起動中に実行した重複検出の結果</p>
      <ul className="inspector-linked-assets">
        {others.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              title={item.path}
              onClick={() => onOpen(item.id)}
            >
              {item.name}
            </button>
          </li>
        ))}
      </ul>
    </InspectorSection>
  );
}
