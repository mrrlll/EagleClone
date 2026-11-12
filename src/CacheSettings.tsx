import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "./ipc";
import type { CacheStats } from "./generated/CacheStats";
export function CacheSettings() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["cache"],
    queryFn: () => invoke("cache_stats"),
    enabled: open,
    refetchInterval: open ? 3000 : false,
  });
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button className="cache-settings">キャッシュ設定</button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog">
          <Dialog.Title>キャッシュ設定</Dialog.Title>
          <Dialog.Description>
            サムネイルと表示用画像を保存します。削除しても原本・タグ・メモは保持されます。
          </Dialog.Description>
          {query.data && (
            <p>
              {(query.data.bytes / 1024 ** 3).toFixed(2)} GiB /{" "}
              {(query.data.limit / 1024 ** 3).toFixed(0)} GiB ·{" "}
              {query.data.files.toLocaleString()} 件
            </p>
          )}
          {query.error && <p role="alert">{String(query.error)}</p>}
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
          <p role="status">{message}</p>
          <Dialog.Close asChild>
            <button className="dialog-close">閉じる</button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
