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
import { getCurrentWindow } from "@tauri-apps/api/window";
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
const HtmlReader = lazy(() => import("./HtmlReader"));
const SheetView = lazy(() => import("../sheets/SheetView"));

export function ViewerWindow({ assetId }: { assetId: string }) {
  const [asset, setAsset] = useState<Asset | null>(null);
  const [error, setError] = useState("");
  const reader = useRef<ReaderHandle>(null);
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
        const next = await invoke("get_asset", { id: assetId });
        if (!current()) return;
        if (next.missing) {
          await appWindow.destroy();
          return;
        }
        setError("");
        setAsset(next);
        document.title = next.name;
        void appWindow.setTitle(next.name).catch(() => {});
      } catch (error) {
        if (!current()) return;
        if (error instanceof NativeError && error.code === "not_found") {
          await appWindow.destroy().catch((error) => setError(String(error)));
        } else setError(String(error));
      }
    }
    const listeners = [
      subscribeAssetChanges(({ ids, refresh: needsRefresh }) => {
        if (needsRefresh || ids.includes(assetId)) void refresh();
      }),
      // Watcher jobs also mark missing files without generating thumbnails.
      subscribeJobChanges(() => void refresh()),
    ];
    void Promise.allSettled(listeners.map(({ ready }) => ready)).then(() => {
      if (!disposed) void refresh();
    });
    return () => {
      disposed = true;
      for (const { stop } of listeners) stop();
    };
  }, [assetId]);

  const kind = readerKind(asset);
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
        <WindowControls onError={notifyError} />
      </header>
      {error && <p role="alert">{error}</p>}
      <Suspense fallback={loading}>
        {asset ? (
          kind === "html" ? (
            <HtmlReader key={asset.id} asset={asset} onClose={requestClose} />
          ) : kind === "pdf" ? (
            <PdfReader asset={asset} onClose={requestClose} ref={reader} />
          ) : kind === "font" ? (
            <FontReader asset={asset} onClose={requestClose} />
          ) : kind === "document" ? (
            <DocumentReader
              asset={asset}
              onClose={requestClose}
              ref={reader}
              onOpenAsset={(id) =>
                void invoke("get_asset", { id })
                  .then((target) =>
                    readerKind(target)
                      ? invoke("open_viewer_window", { assetId: id })
                      : invoke("open_asset", { id, reveal: false }),
                  )
                  .catch((error) => notifyError(String(error)))
              }
            />
          ) : kind === "sheet" ? (
            <SheetView asset={asset} onClose={requestClose} ref={reader} />
          ) : (
            <p role="alert">このファイルは別ウインドウで開けません。</p>
          )
        ) : (
          !error && loading
        )}
      </Suspense>
      <ToastStack />
    </main>
  );
}
