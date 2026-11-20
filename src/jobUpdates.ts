import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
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

export function useJobEvents() {
  const qc = useQueryClient();
  const liveThumbnails = useRef(false);
  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    const pending = new Set<string>();
    let reading = false;
    const invalidate = () =>
      void qc.invalidateQueries({
        queryKey: ["assets"],
        refetchType: "active",
      });
    const track = (pending: Promise<() => void>, ready?: () => void) => {
      void pending
        .then((stop) => {
          if (disposed) stop();
          else {
            stops.push(stop);
            ready?.();
          }
        })
        .catch(() => {
          // The periodic job query detects progress and completion if listeners fail.
        });
    };
    track(
      listen("jobs-changed", () => {
        void qc.invalidateQueries(
          { queryKey: ["jobs"] },
          { cancelRefetch: false },
        );
      }),
    );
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
            { queryKey: ["assets"] },
            (data) => {
              if (!data) return data;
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
          qc.setQueriesData<Asset>({ queryKey: ["singleAsset"] }, (asset) =>
            asset ? mergeThumbnails([asset], updates)[0] : asset,
          );
        }
      } catch {
        // Recover from a failed delta by fetching the current snapshot.
        invalidate();
      } finally {
        reading = false;
      }
    }
    track(
      listen<{ ids: string[]; refresh: boolean }>(
        "assets-changed",
        ({ payload }) => {
          if (payload.refresh) invalidate();
          for (const id of payload.ids) pending.add(id);
          void flush();
        },
      ),
      () => {
        liveThumbnails.current = true;
      },
    );
    return () => {
      disposed = true;
      liveThumbnails.current = false;
      for (const stop of stops) stop();
    };
  }, [qc]);
  return liveThumbnails;
}
