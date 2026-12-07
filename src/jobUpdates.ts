import { queryKeys } from "./queryKeys";
import { useEffect, useRef } from "react";
import { subscribeTauriEvent, tauriEvents } from "./events";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { invoke } from "./ipc";
import type { Page } from "./generated/Page";
import type { ThumbnailUpdate } from "./generated/ThumbnailUpdate";
import type { Asset } from "./generated/Asset";

export function mergeThumbnails<
  T extends Pick<
    Asset,
    "id" | "path" | "thumbnail" | "width" | "height" | "duration_ms"
  >,
>(assets: T[], updates: Map<string, ThumbnailUpdate>) {
  let result: T[] | undefined;
  for (let index = 0; index < assets.length; index++) {
    const asset = assets[index];
    const update = updates.get(asset.id);
    if (
      !update ||
      update.path !== asset.path ||
      (update.thumbnail === asset.thumbnail &&
        update.width === asset.width &&
        update.height === asset.height &&
        update.duration_ms === asset.duration_ms)
    )
      continue;
    result ??= assets.slice();
    result[index] = { ...asset, ...update };
  }
  return result ?? assets;
}

export function subscribeJobChanges(onChange: () => void) {
  return subscribeTauriEvent(tauriEvents.jobsChanged, onChange);
}

export function subscribeAssetChanges(
  onChange: (change: { ids: string[]; refresh: boolean }) => void,
) {
  return subscribeTauriEvent<{ ids: string[]; refresh: boolean }>(
    tauriEvents.assetsChanged,
    ({ payload }) => onChange(payload),
  );
}

export function useJobEvents() {
  const qc = useQueryClient();
  const liveThumbnails = useRef(false);
  useEffect(() => {
    let disposed = false;
    const pending = new Set<string>();
    let reading = false;
    const invalidate = () =>
      void qc.invalidateQueries({
        queryKey: queryKeys.assets(),
        refetchType: "active",
      });
    const jobs = subscribeJobChanges(() => {
      void qc.invalidateQueries(
        { queryKey: queryKeys.jobs() },
        { cancelRefetch: false },
      );
    });
    // The periodic job query detects progress if registration fails.
    void jobs.ready.catch(() => {});
    async function flush() {
      if (reading) return;
      reading = true;
      try {
        while (!disposed && pending.size) {
          const ids = [...pending].slice(0, 512);
          for (const id of ids) pending.delete(id);
          const rows = await invoke("thumbnail_updates", { ids });
          if (disposed) return;
          const updates = new Map(rows.map((row) => [row.id, row]));
          qc.setQueriesData<InfiniteData<Page>>(
            { queryKey: queryKeys.assets() },
            (data) => {
              if (!data?.pages) return data;
              let changed = false;
              const pages = data.pages.map((page) => {
                const items = mergeThumbnails(page.items, updates);
                if (items === page.items) return page;
                changed = true;
                return { ...page, items };
              });
              return changed ? { ...data, pages } : data;
            },
          );
          qc.setQueriesData<Asset>(
            { queryKey: queryKeys.singleAsset() },
            (asset) => (asset ? mergeThumbnails([asset], updates)[0] : asset),
          );
        }
      } catch {
        // Recover from a failed delta by fetching the current snapshot.
        invalidate();
      } finally {
        reading = false;
      }
    }
    const assets = subscribeAssetChanges(({ ids, refresh }) => {
      if (refresh) invalidate();
      for (const id of ids) pending.add(id);
      void flush();
    });
    void assets.ready
      .then(() => {
        if (!disposed) liveThumbnails.current = true;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      liveThumbnails.current = false;
      jobs.stop();
      assets.stop();
    };
  }, [qc]);
  return liveThumbnails;
}
