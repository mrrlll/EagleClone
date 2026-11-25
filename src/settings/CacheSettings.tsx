import { queryKeys } from "../queryKeys";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";

/** 環境設定 → キャッシュ: how much the thumbnails take, and clearing them. */
export function CacheSettings() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.cache(),
    queryFn: () => invoke("cache_stats"),
    refetchInterval: 3000,
  });
  return (
    <section className="settings-group">
      <h3>サムネイルと表示用画像</h3>
      <p className="settings-note">
        削除しても原本・タグ・メモは保持されます。表示中の画像は作り直します。
      </p>
      {query.data && (
        <p className="settings-row">
          <span>使用量</span>
          <span>
            {(query.data.bytes / 1024 ** 3).toFixed(2)} GiB /{" "}
            {(query.data.limit / 1024 ** 3).toFixed(0)} GiB ·{" "}
            {query.data.files.toLocaleString()} 件
          </span>
        </p>
      )}
      {query.error && <p role="alert">{String(query.error)}</p>}
      <div className="collection-actions">
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await invoke("clear_cache");
              setMessage(
                "キャッシュを削除しました。表示中の画像は再生成されます。",
              );
              await qc.invalidateQueries();
            } catch (e) {
              setMessage(String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "削除中…" : "生成済みキャッシュを削除"}
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
