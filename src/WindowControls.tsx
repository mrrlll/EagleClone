import { useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Icon } from "./Icon";
export function WindowControls({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const appWindow = useMemo(() => getCurrentWindow(), []);
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const sync = () => {
      void appWindow
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch((error) => {
          if (!disposed) onError(String(error));
        });
    };
    sync();
    appWindow
      .onResized(sync)
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((error) => {
        if (!disposed) onError(String(error));
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [appWindow, onError]);
  const run = (action: () => Promise<void>) => {
    void action().catch((error) => onError(String(error)));
  };
  return (
    <div
      className="window-controls"
      data-tauri-drag-region="false"
      role="group"
      aria-label="ウィンドウの操作"
    >
      <button
        aria-label="最小化"
        title="最小化"
        onClick={() => run(() => appWindow.minimize())}
      >
        <Icon name="minimize" />
      </button>
      <button
        aria-label={maximized ? "元に戻す" : "最大化"}
        title={maximized ? "元に戻す" : "最大化"}
        onClick={() =>
          run(async () => {
            await appWindow.toggleMaximize();
            setMaximized(await appWindow.isMaximized());
          })
        }
      >
        <Icon name={maximized ? "restore" : "maximize"} />
      </button>
      <button
        className="window-close"
        aria-label="ウィンドウを閉じる"
        title="閉じる"
        onClick={() => run(() => appWindow.close())}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
