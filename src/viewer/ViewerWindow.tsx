import { registerExitReader } from "../app/exitSave";
import { isDialogOpen, shouldIgnoreKey } from "../keyboard";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { subscribeAssetChanges, subscribeJobChanges } from "../jobUpdates";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { Preview } from "./Preview";
import { isUnregistered } from "../externalAsset";
import { readerKind } from "../app/readers";
import { ToastStack } from "../app/Toast";
import { notifyError } from "../app/useNotifications";
import type { Asset } from "../generated/Asset";
import { invoke, NativeError } from "../ipc";
import { WindowControls } from "../ui/WindowControls";
import type { ReaderHandle } from "./ReaderHandle";
import "./viewer-window.css";

const FontReader = lazy(() => import("./FontReader"));
const PdfReader = lazy(() => import("./pdf/PdfReader"));
const DocumentReader = lazy(() => import("../documents/DocumentReader"));
const SheetView = lazy(() => import("../sheets/SheetView"));

export function ViewerWindow({ assetId }: { assetId: string }) {
  const [currentId, setCurrentId] = useState(assetId);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [error, setError] = useState("");
  const reader = useRef<ReaderHandle>(null);
  useEffect(() => registerExitReader(reader), []);
  const closing = useRef(false);
  const requestClose = useCallback(() => {
    void getCurrentWindow()
      .close()
      .catch((error) => notifyError(String(error)));
  }, []);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    async function close() {
      if (closing.current) return;
      closing.current = true;
      try {
        if (!reader.current || (await reader.current.flush()))
          await appWindow.destroy();
      } catch (error) {
        notifyError(String(error));
      } finally {
        closing.current = false;
      }
    }
    const closeListener = appWindow.onCloseRequested((event) => {
      event.preventDefault();
      void close();
    });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || shouldIgnoreKey(event, "isComposing"))
        return;
      // The reader handles Escape first, including cell edits and dialogs.
      setTimeout(() => {
        if (!event.defaultPrevented && !isDialogOpen()) void close();
      });
    };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      void closeListener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let refreshId = 0;
    const appWindow = getCurrentWindow();
    async function refresh() {
      const request = ++refreshId;
      const current = () => !disposed && request === refreshId;
      try {
        const next = await invoke("get_viewer_asset", { id: currentId });
        if (!current()) return;
        if (next.missing && !isUnregistered(next.id)) {
          if (!reader.current || (await reader.current.flush())) await appWindow.destroy();
          else setError("参照先を確認できません。編集中の内容を保持しています。");
          return;
        }
        setError("");
        setAsset(next);
        document.title = next.name;
        void appWindow.setTitle(next.name).catch(() => {});
      } catch (error) {
        if (!current()) return;
        if (error instanceof NativeError && error.code === "not_found") {
          if (!reader.current || (await reader.current.flush())) {
            await appWindow.destroy().catch((error) => setError(String(error)));
          } else setError("参照先を確認できません。編集中の内容を保持しています。");
        } else setError(String(error));
      }
    }
    const replaced = listen<string>("external-view-asset", ({ payload }) => {
      if (!disposed) setCurrentId(payload);
    });
    const listeners = [
      subscribeAssetChanges(({ ids, refresh: needsRefresh }) => {
        if (needsRefresh || ids.includes(currentId)) void refresh();
      }),
      // Watcher jobs also mark missing files without generating thumbnails.
      subscribeJobChanges(() => void refresh()),
    ];
    void Promise.allSettled([replaced, ...listeners.map(({ ready }) => ready)]).then(() => {
      if (!disposed) void refresh();
    });
    return () => {
      disposed = true;
      for (const { stop } of listeners) stop();
      void replaced.then((stop) => stop()).catch(() => {});
    };
  }, [currentId]);

  const loading = (
    <div className="inline-pdf-loading" role="status">
      プレビューを準備しています…
    </div>
  );
  return (
    <main className="viewer-window">
      <header className="library-header" data-tauri-drag-region="deep">
        <div className="pdf-location-title" title={asset?.name}>
          {asset?.name}
        </div>
        {asset && (
          <ImportControl
            asset={asset}
            onImported={async (next) => {
              try {
                await invoke("open_viewer_window", { assetId: next.id });
                await getCurrentWindow().destroy();
              } catch (error) {
                setAsset(next);
                setCurrentId(next.id);
                notifyError(String(error));
              }
            }}
          />
        )}
        <WindowControls onError={notifyError} />
      </header>
      {error && <p role="alert">{error}</p>}
      <Suspense fallback={loading}>
        {asset ? (
          <ViewerContent
            key={asset.id}
            asset={asset}
            onClose={requestClose}
            reader={reader}
          />
        ) : (
          !error && loading
        )}
      </Suspense>
      <ToastStack />
    </main>
  );
}

export function ImportControl({
  asset,
  onImported,
}: {
  asset: Asset;
  onImported: (asset: Asset) => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  if (!isUnregistered(asset.id)) return null;
  return (
    <>
      <span className="external-status">未登録</span>
      <button
        className="external-viewer-action"
        disabled={asset.missing || busy}
        onClick={async () => {
          setBusy(true);
          setFailure(undefined);
          try {
            await onImported(await invoke("import_external", { id: asset.id }));
          } catch (error) {
            setFailure({ id: asset.id, message: String(error) });
          } finally {
            setBusy(false);
          }
        }}
      >
        インポート
      </button>
      {failure?.id === asset.id && <span role="alert">{failure.message}</span>}
    </>
  );
}

export function ViewerContent({
  asset,
  onClose,
  reader,
}: {
  asset: Asset;
  onClose: () => void;
  reader: React.RefObject<ReaderHandle | null>;
}) {
  if (asset.missing)
    return <p role="alert">ファイルの参照先を確認できません。</p>;
  switch (readerKind(asset)) {
    case "pdf":
      return <PdfReader asset={asset} onClose={onClose} ref={reader} />;
    case "font":
      return <FontReader asset={asset} onClose={onClose} />;
    case "document":
      return (
        <DocumentReader
          asset={asset}
          onClose={onClose}
          ref={reader}
          onOpenAsset={(id) =>
            void invoke("open_viewer_window", { assetId: id }).catch((error) =>
              notifyError(String(error)),
            )
          }
        />
      );
    case "sheet":
      return <SheetView asset={asset} onClose={onClose} ref={reader} />;
    default:
      if (asset.kind === "audio") return <ViewerAudio asset={asset} />;
      return (
        <Preview
          asset={asset}
          inline
          compatibleVideo
          onClose={onClose}
          onNavigate={() => {}}
          canPrevious={false}
          canNext={false}
        />
      );
  }
}

function ViewerAudio({ asset }: { asset: Asset }) {
  const preview = useQuery({
    queryKey: ["viewer-audio", asset.id],
    queryFn: () =>
      invoke("preview_info", { id: asset.id, animate: false, page: 0 }),
    retry: false,
  });
  if (preview.error) return <p role="alert">{String(preview.error)}</p>;
  if (!preview.data) return <p role="status">音声を準備しています…</p>;
  return (
    <audio
      controls
      src={convertFileSrc(asset.id, "media") + "?v=" + preview.data.version}
    />
  );
}
