import { ContextMenuPortal } from "../ui/ContextMenu";
import { isExitSavePending, registerExitReader } from "./exitSave";
import { Suspense, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { isUnregistered } from "../externalAsset";
import { invoke } from "../ipc";
import type { Asset } from "../generated/Asset";
import { prepareReaderClose, type ReaderHandle } from "../viewer/ReaderHandle";
import { ImportControl, ViewerContent } from "../viewer/ViewerWindow";
import { notifyError } from "./useNotifications";

export function useExternalOpens(
  enqueue: React.Dispatch<React.SetStateAction<Asset[]>>,
) {
  const client = useQueryClient();
  useEffect(() => {
    let active = true;
    let running = false;
    let pending = false;
    const drain = async () => {
      pending = true;
      if (running || !active) return;
      running = true;
      try {
        while (pending && active) {
          pending = false;
          const results = await invoke("take_external_opens");
          if (!active) break;
          for (const { asset, error } of results) {
            if (error) notifyError(error);
            if (asset)
              enqueue((queue) =>
                queue.some((item) => item.id === asset.id)
                  ? queue
                  : isUnregistered(asset.id) &&
                      queue.some(
                        (item) =>
                          isUnregistered(item.id) && item.path === asset.path,
                      )
                    ? queue.map((item) =>
                        isUnregistered(item.id) && item.path === asset.path
                          ? asset
                          : item,
                      )
                    : [...queue, asset],
              );
          }
        }
      } catch (error) {
        if (active) notifyError(String(error));
      } finally {
        running = false;
      }
    };
    const ready = listen("external-open-pending", () => void drain());
    const history = listen(
      "external-history-changed",
      () => void client.invalidateQueries(),
    );
    void ready.then(drain).catch((error) => notifyError(String(error)));
    return () => {
      active = false;
      void ready.then((stop) => stop()).catch(() => {});
      void history.then((stop) => stop()).catch(() => {});
    };
  }, [client, enqueue]);
}

export function ExternalViewer({
  asset,
  onClose,
  onImported,
}: {
  asset: Asset;
  onClose: (id: string) => void;
  onImported: (asset: Asset) => void;
}) {
  const reader = useRef<ReaderHandle>(null);
  const closing = useRef(false);
  useEffect(() => registerExitReader(reader), []);
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null);
  async function close() {
    if (closing.current || isExitSavePending()) return;
    closing.current = true;
    try {
      if (await prepareReaderClose([reader.current]) && !isExitSavePending()) onClose(asset.id);
    } finally {
      closing.current = false;
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="external-viewer-dialog"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (
              event.isComposing ||
              event.repeat ||
              menuHost?.querySelector("[data-context-menu-root]") ||
              (event.target instanceof Element &&
                event.target
                  .closest(".external-viewer-dialog")
                  ?.querySelector(".pdf-reading-bubble")) ||
              reader.current?.escape?.()
            ) {
              event.preventDefault();
            }
          }}
        >
          <header className="library-header">
            <Dialog.Title>{asset.name}</Dialog.Title>
            <ImportControl asset={asset} onImported={onImported} />
            <Dialog.Close
              className="external-viewer-action"
              aria-label="閉じる"
            >
              閉じる
            </Dialog.Close>
          </header>
          <div ref={setMenuHost} />
          <ContextMenuPortal.Provider value={menuHost}>
            <Suspense
              fallback={<p role="status">プレビューを準備しています…</p>}
            >
              <ViewerContent
                key={asset.id}
                asset={asset}
                reader={reader}
                onClose={() => void close()}
              />
            </Suspense>
          </ContextMenuPortal.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
