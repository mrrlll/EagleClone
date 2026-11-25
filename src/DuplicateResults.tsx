import { queryKeys } from "./queryKeys";
import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import type { DuplicatePage } from "./generated/DuplicatePage";

export function DuplicateResults({
  jobId,
  onClose,
  onInspect,
}: {
  jobId: string;
  onClose: () => void;
  onInspect: (id: string) => Promise<void>;
}) {
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
  const [inspecting, setInspecting] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const query = useQuery({
    queryKey: queryKeys.duplicatePage(jobId, page),
    queryFn: () =>
      invoke("duplicate_page", {
        id: jobId,
        offset: page * 256,
      }),
    retry: false,
  });
  const data = query.data;
  const rows = useVirtualizer({
    count: data?.items.length ?? 0,
    getScrollElement: () => scroll.current,
    estimateSize: () => 92,
    overscan: 4,
  });
  function navigate(next: number) {
    setPage(next);
    scroll.current?.scrollTo({ top: 0 });
  }
  async function inspect(id: string) {
    setInspecting(id);
    setError("");
    try {
      await onInspect(id);
    } catch (e) {
      setError(String(e));
    } finally {
      setInspecting(null);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog duplicate-results">
          <div className="duplicate-results-header">
            <div>
              <Dialog.Title>完全一致の重複</Dialog.Title>
              <small>
                {data
                  ? `${data.total_groups.toLocaleString()} 組 · ${data.total_items.toLocaleString()} 件`
                  : "結果を読み込んでいます…"}
              </small>
            </div>
            <Dialog.Close asChild>
              <button aria-label="重複一覧を閉じる">×</button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="duplicate-description">
        検出時点の一致結果です。項目を選ぶと最新の詳細を開きます。削除は情報パネルの「元ファイルの操作」から行えます。
          </Dialog.Description>
          {!!data?.skipped && (
            <p className="duplicate-skipped">
              変更・読取エラーにより {data.skipped.toLocaleString()}{" "}
              件を除外しました。理由はバックグラウンド処理から確認できます。
            </p>
          )}
          {(error || query.error) && (
            <p role="alert" className="error">
              {error || String(query.error)}
            </p>
          )}
          <div
            ref={scroll}
            className="duplicate-results-list"
            role="list"
            aria-label="内容が一致したファイル"
          >
            {query.isPending ? (
              <p className="duplicate-empty" role="status">
                読み込み中…
              </p>
            ) : data?.total_items === 0 ? (
              <p className="duplicate-empty">
                内容が完全に一致するファイルは見つかりませんでした。
              </p>
            ) : (
              <div
                style={{ height: rows.getTotalSize(), position: "relative" }}
              >
                {rows.getVirtualItems().map((row) => {
                  const item = data!.items[row.index];
                  const asset = item.asset;
                  return (
                    <div
                      key={asset.id}
                      role="listitem"
                      style={{
                        position: "absolute",
                        top: row.start,
                        left: 0,
                        width: "100%",
                        height: row.size,
                      }}
                    >
                      <button
                        className="duplicate-item"
                        disabled={!!inspecting}
                        onClick={() => void inspect(asset.id)}
                        title={asset.path}
                      >
                        <div className="duplicate-thumb">
                          {asset.thumbnail && (
                            <img
                              src={convertFileSrc(asset.thumbnail)}
                              alt=""
                              loading="lazy"
                              onError={(e) => {
                                e.currentTarget.style.visibility = "hidden";
                              }}
                            />
                          )}
                        </div>
                        <div className="duplicate-item-info">
                          <span>{asset.name}</span>
                          <small className="duplicate-path">{asset.path}</small>
                          <small>
                            同一ファイル {item.group_size.toLocaleString()} 件{" "}
                            <span className="duplicate-hash">
                              SHA-256 {item.hash.slice(0, 12)}…
                            </span>
                          </small>
                        </div>
                        <span className="duplicate-inspect">
                          {inspecting === asset.id ? "確認中…" : "詳細を開く"}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="duplicate-pagination">
            <span>
              {page + 1} /{" "}
              {Math.max(1, Math.ceil((data?.total_items ?? 0) / 256))} ページ
            </span>
            <button
              disabled={page === 0 || query.isFetching}
              onClick={() => navigate(page - 1)}
            >
              前へ
            </button>
            <button
              disabled={
                !data ||
                (page + 1) * 256 >= data.total_items ||
                query.isFetching
              }
              onClick={() => navigate(page + 1)}
            >
              次へ
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
