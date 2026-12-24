import { queryKeys } from "../queryKeys";
import { extension, fileName } from "../paths";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "../ipc";
import { Icon } from "../ui/Icon";
import { TagField } from "../tags/TagPicker";
import { rememberUndo } from "../app/libraryUndo";
import { formatDateTime, formatFileSize } from "../format";
import { collectionPath } from "../collectionModel";
import type { Selection } from "../generated/Selection";
import type { Asset } from "../generated/Asset";
import { tagGroups } from "./tagGroups";

function format(asset: Asset) {
  return extension(fileName(asset.path))?.toUpperCase() ?? "—";
}

function Compare({ assets }: { assets: Asset[] }) {
  const rows: [string, (asset: Asset) => string][] = [
    [
      "寸法",
      (asset) =>
        asset.width && asset.height ? asset.width + " × " + asset.height : "—",
    ],
    ["サイズ", (asset) => formatFileSize(asset.size)],
    ["形式", format],
    ["評価", (asset) => String(asset.rating)],
    ["タグ", (asset) => asset.tags.replaceAll(",", "、") || "—"],
  ];
  return (
    <details className="inspector-section selection-compare">
      <summary>並べて比べる</summary>
      <div>
        <table>
          <thead>
            <tr>
              <td />
              {assets.map((asset) => (
                <th scope="col" key={asset.id}>
                  {asset.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, value]) => {
              const values = assets.map(value);
              return (
                <tr
                  key={label}
                  className={
                    new Set(values).size > 1 ? "values-differ" : undefined
                  }
                >
                  <th scope="row">{label}</th>
                  {values.map((value, index) => (
                    <td key={assets[index].id}>{value}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function MultiInspector({
  selection,
  count,
  onRate,
  onSelectIds,
  onBulkEdit,
}: {
  selection: Selection;
  count: number;
  onRate: (rating: number, selection: Selection) => Promise<void>;
  onSelectIds: (ids: string[]) => void;
  onBulkEdit: () => void;
}) {
  const qc = useQueryClient();
  const samples = useQuery({
    queryKey: queryKeys.selectionPreview(selection),
    queryFn: () => invoke("selection_preview", { selection }),
  });
  const details = useQuery({
    queryKey: queryKeys.selectionInfo(selection),
    queryFn: () => invoke("selection_info", { selection }),
  });
  const collections = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const info = details.data;
  const { common, partial } = tagGroups(info?.tags ?? {}, info?.count ?? 0);
  const folders = collections.data?.filter((folder) => !folder.filter) ?? [];
  const names = collections.data ?? [];
  async function refresh() {
    await Promise.all(
      [
        queryKeys.assets(),
        queryKeys.selectionInfo(),
        queryKeys.selectionPreview(),
        queryKeys.singleAsset(),
        queryKeys.tags(),
        queryKeys.assetCollections(),
        queryKeys.collectionCounts(),
      ].map((key) => qc.invalidateQueries({ queryKey: key })),
    );
  }
  async function perform(run: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (error) {
      setError(String(error));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  function setTag(tag: string, add: boolean) {
    void perform(async () => {
      const ids = await invoke("set_selection_tag", { selection, tag, add });
      await refresh();
      if (ids.length) {
        rememberUndo(
          ids.length + " 件のタグを更新しました",
          "tag",
          async () => {
            await invoke("set_selection_tag", {
              selection: { kind: "ids", ids },
              tag,
              add: !add,
            });
            await refresh();
          },
        );
      }
    });
  }
  function setFolder(id: string, remove: boolean) {
    void perform(async () => {
      await invoke("assign_selection", { id, selection, remove });
      await refresh();
    });
  }
  const range = ([min, max]: [number, number]) =>
    min === max ? String(min) : min + "〜" + max;
  return (
    <section className="multi-inspector" aria-label="複数選択の情報">
      <div className="selection-contact-sheet">
        {samples.data?.map((asset) => (
          <div key={asset.id}>
            {asset.kind === "html" ? (
              <Icon name="html" />
            ) : asset.thumbnail ? (
              <img src={convertFileSrc(asset.thumbnail)} alt={asset.name} />
            ) : (
              <Icon name="library" />
            )}
          </div>
        ))}
        {samples.data && count > samples.data.length && (
          <div className="selection-overflow">
            +{count - samples.data.length}
          </div>
        )}
      </div>
      <h2>{count.toLocaleString()} 件を選択中</h2>
      {info && (
        <section className="inspector-section" aria-label="選択の内訳">
          <div className="selection-formats">
            {Object.entries(info.formats).map(([format, count]) => (
              <button
                key={format}
                type="button"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    onSelectIds(
                      await invoke("selection_format_ids", {
                        selection,
                        format,
                      }),
                    );
                  })
                }
              >
                {format.toUpperCase() || "その他"} {count}
              </button>
            ))}
          </div>
          <dl className="inspector-info">
            <dt>合計サイズ</dt>
            <dd>{formatFileSize(info.size)}</dd>
            {info.widths && info.heights && (
              <>
                <dt>寸法の範囲</dt>
                <dd>
                  幅 {range(info.widths)} ・ 高さ {range(info.heights)}
                </dd>
              </>
            )}
            {info.indexed && (
              <>
                <dt>追加日</dt>
                <dd>
                  {formatDateTime(info.indexed[0])}
                  {info.indexed[0] !== info.indexed[1] &&
                    "〜" + formatDateTime(info.indexed[1])}
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
      <fieldset disabled={busy || !info} className="metadata-fields">
        <legend className="multi-field-label">評価</legend>
        <div
          className="rating-field"
          role="group"
          aria-label="選択ファイルの評価"
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              aria-label={"選択ファイルの評価 " + n}
              aria-pressed={(info?.rating ?? 0) >= n}
              onClick={() =>
                void perform(async () => {
                  await onRate(info?.rating === n ? 0 : n, selection);
                  await refresh();
                })
              }
            >
              <Icon name="star" />
            </button>
          ))}
          <button
            type="button"
            className="clear-rating"
            onClick={() =>
              void perform(async () => {
                await onRate(0, selection);
                await refresh();
              })
            }
          >
            評価を解除
          </button>
        </div>
        {info?.rating === null && <small>混在</small>}
        <section className="inspector-section">
          <h3>タグ</h3>
          <TagField
            values={common}
            onChange={(next) => {
              const added = next.find((tag) => !common.includes(tag));
              const removed = common.find((tag) => !next.includes(tag));
              if (added) setTag(added, true);
              else if (removed) setTag(removed, false);
            }}
          />
          {partial.length > 0 && (
            <div
              className="tag-field partial-tags"
              aria-label="一部に付いているタグ"
            >
              {partial.map(([tag, used]) => (
                <span className="tag-chip" key={tag}>
                  <button
                    className="partial-tag-name"
                    type="button"
                    aria-label={tag + "を全部に付ける"}
                    onClick={() => setTag(tag, true)}
                  >
                    {tag} {used}/{info?.count}
                  </button>
                  <button
                    type="button"
                    aria-label={tag + "を全部から外す"}
                    onClick={() => setTag(tag, false)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>
        <section className="inspector-section">
          <h3>所属フォルダ</h3>
          <div className="tag-field">
            {folders
              .filter(({ id }) => !!info?.collections[id])
              .map((folder) => (
                <span className="tag-chip" key={folder.id}>
                  {collectionPath(folder, names)}
                  {info?.collections[folder.id] !== info?.count &&
                    " " + info?.collections[folder.id] + "/" + info?.count}
                  <button
                    type="button"
                    aria-label={folder.name + "から全部外す"}
                    onClick={() => setFolder(folder.id, true)}
                  >
                    ×
                  </button>
                </span>
              ))}
          </div>
          {folders.some(({ id }) => info?.collections[id] !== info?.count) && (
            <select
              aria-label="選択ファイルをフォルダに追加"
              value=""
              onChange={(event) => setFolder(event.target.value, false)}
            >
              <option value="" disabled>
                ＋ フォルダに追加…
              </option>
              {folders
                .filter(({ id }) => info?.collections[id] !== info?.count)
                .map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {collectionPath(folder, names)}
                  </option>
                ))}
            </select>
          )}
        </section>
      </fieldset>
      {samples.data?.length === count && count <= 4 && (
        <Compare assets={samples.data} />
      )}
      <button
        type="button"
        className="multi-bulk-edit"
        disabled={busy}
        onClick={onBulkEdit}
      >
        名前・メモもまとめて編集…
      </button>
      {(error || details.error || samples.error || collections.error) && (
        <p role="alert">
          {error || String(details.error ?? samples.error ?? collections.error)}
        </p>
      )}
    </section>
  );
}
