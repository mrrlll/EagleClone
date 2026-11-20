import { formatDateTime } from "./format";
import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "./ipc";
import type { CollectorPage } from "./generated/CollectorPage";
import type { CollectorEntry } from "./generated/CollectorEntry";
import { InspectorSection } from "./inspector/InspectorSection";

/** Paths are kept with the Windows long-path prefix; shown without it. */
const plainPath = (path: string) =>
  path.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? "\\\\" : ""));

function CaptureLink({
  entry,
  onError,
}: {
  entry: CollectorEntry;
  onError: (error: string) => void;
}) {
  return (
    <div className="capture-source">
      <strong>{entry.page_title || entry.display_name}</strong>
      <small>
        {entry.kind === "screenshot"
          ? "ページのスクリーンショット"
          : "ブラウザーから収集"}{" "}
        · {formatDateTime(entry.received_ms, "full")}
      </small>
      {entry.page_url && (
        <>
          <span className="capture-url" title={entry.page_url}>
            {entry.page_url}
          </span>
          <button
            type="button"
            onClick={() =>
              void invoke("open_collector_page", { id: entry.id }).catch(
                (error) => onError(String(error)),
              )
            }
          >
            元ページを開く
          </button>
        </>
      )}
      {entry.image_url && (
        <span className="capture-url" title={entry.image_url}>
          画像: {entry.image_url}
        </span>
      )}
    </div>
  );
}
export function CollectorSources({
  assetId,
  onError,
}: {
  assetId: string | null;
  onError: (error: string) => void;
}) {
  const query = useQuery({
    queryKey: ["collectorSources", assetId],
    queryFn: () => invoke("collector_entries", { assetId, offset: 0 }),
    enabled: !!assetId,
  });
  if (!assetId || !query.data?.items.length) return null;
  const sourceUrl = query.data.items.find(({ page_url }) =>
    /^https?:\/\//i.test(page_url ?? ""),
  )?.page_url;
  return (
    <InspectorSection
      id="sources"
      title="収集元の履歴"
      className="capture-sources"
    >
      {sourceUrl && (
        <p className="inspector-path">
          出典 URL{" "}
          <a
            href={sourceUrl}
            onClick={(event) => {
              event.preventDefault();
              void invoke("open_link", { url: sourceUrl }).catch((error) =>
                onError(String(error)),
              );
            }}
          >
            {sourceUrl}
          </a>
        </p>
      )}
      {query.data.items.map((entry) => (
        <CaptureLink key={entry.id} entry={entry} onError={onError} />
      ))}
      {query.data.total > 64 && (
        <p>ほかの履歴は「ブラウザー収集」から確認できます。</p>
      )}
    </InspectorSection>
  );
}
/** 環境設定 → ブラウザー収集: the link with Chrome／Edge, where files go, and what arrived. */
export function CollectorSettings({
  onError,
}: {
  onError: (error: string) => void;
}) {
  const open = true;
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["collector", offset],
    queryFn: () => invoke("collector_entries", { assetId: null, offset }),
    enabled: open,
    refetchInterval: open ? 2000 : false,
  });
  const folder = useQuery({
    queryKey: ["collectorFolder"],
    queryFn: () => invoke("collector_folder"),
    enabled: open,
  });
  const shown = folder.data && plainPath(folder.data);
  async function chooseFolder() {
    try {
      const path = await openDialog({ directory: true, multiple: false });
      if (!path || Array.isArray(path)) return;
      await invoke("set_collector_folder", { path });
      await qc.invalidateQueries({ queryKey: ["collectorFolder"] });
    } catch (error) {
      setMessage(String(error));
    }
  }
  async function perform(
    command: "retry_collector" | "discard_collector",
    id: string,
  ) {
    setBusy(true);
    setMessage("");
    try {
      await invoke(command, { id });
      await qc.invalidateQueries({ queryKey: ["collector"] });
    } catch (error) {
      onError(String(error));
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  async function setup(uninstall: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const path = await invoke("setup_browser_collector", {
        uninstall,
      });
      setMessage(
        uninstall
          ? "ブラウザー連携の登録を元に戻しました。"
          : `連携を設定しました。Chrome／Edgeの拡張機能画面で開発者モードを有効にし、「パッケージ化されていない拡張機能を読み込む」で次のフォルダを選びます。\n${path}`,
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="collector-dialog">
      <section className="settings-group">
        <h3>保存先</h3>
        <p className="settings-note">
          ブラウザーで保存した画像は、ダウンロードフォルダから下の保存先へ移して登録します。アプリが閉じている間の受信も起動後に取り込みます。フォルダを選ばずに保存したものは「インポート」に入ります。
        </p>
        <div className="collector-folder">
          <span>保存先</span>
          <code title={shown ?? ""}>
            {shown ?? "ダウンロードした場所のまま"}
          </code>
          <button
            type="button"
            disabled={busy}
            onClick={() => void chooseFolder()}
          >
            変更…
          </button>
        </div>
      </section>
      <section className="settings-group">
        <h3>Chrome／Edge との連携</h3>
        <div className="collection-actions">
          <button disabled={busy} onClick={() => void setup(false)}>
            Chrome／Edgeとの連携を設定
          </button>
          <button disabled={busy} onClick={() => void setup(true)}>
            連携の登録を元に戻す
          </button>
        </div>
        {message && (
          <p role="status" className="capture-message">
            {message}
          </p>
        )}
      </section>
      <section className="settings-group">
        <h3>受信の履歴</h3>
        {query.error && <p role="alert">{String(query.error)}</p>}
        <div className="collector-items">
          {query.data?.items.map((entry) => (
            <article key={entry.id}>
              <CaptureLink entry={entry} onError={onError} />
              <span className="capture-url" title={plainPath(entry.file_path)}>
                保存先: {plainPath(entry.file_path)}
              </span>
              {entry.error ? (
                <>
                  <p role="alert">{entry.error}</p>
                  <div className="collection-actions">
                    <button
                      disabled={busy}
                      onClick={() => void perform("retry_collector", entry.id)}
                    >
                      現在のファイルで再試行
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void perform("discard_collector", entry.id)
                      }
                    >
                      受信記録を破棄
                    </button>
                  </div>
                </>
              ) : (
                <small>
                  {entry.asset_id ? "参照登録済み" : "取り込み待ち"}
                </small>
              )}
            </article>
          ))}
        </div>
        {query.data?.total === 0 && <p>受信履歴はまだありません。</p>}
        <div className="collection-actions">
          <button
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 64))}
          >
            前へ
          </button>
          <span>{query.data?.total.toLocaleString() ?? "—"} 件</span>
          <button
            disabled={offset + 64 >= (query.data?.total ?? 0)}
            onClick={() => setOffset(offset + 64)}
          >
            次へ
          </button>
        </div>
      </section>
    </div>
  );
}
