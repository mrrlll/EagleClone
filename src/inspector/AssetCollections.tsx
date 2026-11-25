import { queryKeys } from "../queryKeys";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../ui/Icon";
import { collectionPath } from "../collectionModel";
import type { Collection } from "../generated/Collection";

export function AssetCollections({
  assetId,
  onSelect,
}: {
  assetId: string;
  onSelect: (c: Collection) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const all = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  const memberships = useQuery({
    queryKey: queryKeys.assetCollections(assetId),
    queryFn: () => invoke("asset_collections", { assetId }),
  });
  const available =
    all.data?.filter(
      (c) => !c.filter && !memberships.data?.some((m) => m.id === c.id),
    ) ?? [];
  async function assign(id: string, remove: boolean) {
    setBusy(true);
    setError("");
    try {
      await invoke("assign_collection", { id, assetIds: [assetId], remove });
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.assetCollections(assetId) }),
        qc.invalidateQueries({ queryKey: queryKeys.assets() }),
        qc.invalidateQueries({ queryKey: queryKeys.selectionSummary() }),
      ]);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="asset-memberships" aria-label="所属フォルダ">
      <div className="membership-heading">
        <span>フォルダ</span>
        <details className="membership-picker">
          <summary aria-label="フォルダに追加" title="フォルダに追加">
            <Icon name="plus" />
          </summary>
          <div className="membership-options">
            {!memberships.isSuccess ? (
              <small>所属を読み込んでいます…</small>
            ) : available.length ? (
              available.map((c) => (
                <button
                  key={c.id}
                  disabled={busy}
                  onClick={() => void assign(c.id, false)}
                  title={collectionPath(c, all.data ?? [])}
                >
                  <Icon name="collection" />
                  <span>{collectionPath(c, all.data ?? [])}</span>
                </button>
              ))
            ) : (
              <small>
                {all.data?.some((c) => !c.filter)
                  ? "すべてに追加済みです"
                  : "左のサイドバーでフォルダを作成できます"}
              </small>
            )}
          </div>
        </details>
      </div>
      <div className="membership-chips">
        {memberships.data?.map((c) => (
          <div className="membership-chip" key={c.id}>
            <button
              disabled={busy}
              title={collectionPath(c, all.data ?? [])}
              onClick={() => onSelect(c)}
            >
              <Icon name="collection" />
              <span>{c.name}</span>
            </button>
            <button
              disabled={busy}
              aria-label={`${c.name}から外す`}
              title="このフォルダから外す"
              onClick={() => void assign(c.id, true)}
            >
              ×
            </button>
          </div>
        ))}
        {memberships.isSuccess && !memberships.data.length && (
          <small>所属なし</small>
        )}
      </div>
      {(error || all.error || memberships.error) && (
        <p role="alert">{error || String(all.error || memberships.error)}</p>
      )}
    </section>
  );
}
