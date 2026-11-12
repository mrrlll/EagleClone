import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { usePluginSettings, useSavePluginSettings } from "./plugins";
import "./settings.css";

/** Built-in plugins that can be turned on and off. */
export function PluginSettingsDialog() {
  const [open, setOpen] = useState(false);
  const settings = usePluginSettings();
  const save = useSavePluginSettings();
  const sheets = settings.data?.sheets ?? false;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button className="cache-settings">プラグイン</button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog plugin-dialog">
          <Dialog.Title>プラグイン</Dialog.Title>
          <Dialog.Description>
            有効にした形式のファイルは、登録したフォルダから自動で読み込まれます。
          </Dialog.Description>
          <ul className="plugin-list">
            <li>
              <div className="plugin-icon" aria-hidden>
                <svg viewBox="0 0 24 24" width="22" height="22">
                  <rect x="3.5" y="4.5" width="17" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15" stroke="currentColor" strokeWidth="1.6" />
                </svg>
              </div>
              <div className="plugin-text">
                <strong>CSV・Excel</strong>
                <p>
                  CSV・TSV・Excel（.xlsx / .xlsm）をシートとして表示します。SUM や VLOOKUP などの関数を計算し、CSV は編集して保存できます。Excel ファイルは閲覧のみで、元のファイルには書き込みません。
                </p>
                {sheets && (
                  <small>オフにすると一覧から隠れます。登録やタグは残り、再びオンにすると戻ります。</small>
                )}
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="CSV・Excel プラグイン"
                  checked={sheets}
                  disabled={settings.isLoading || save.isPending}
                  onChange={(e) => save.mutate({ sheets: e.target.checked })}
                />
                <span />
              </label>
            </li>
          </ul>
          {(settings.error || save.error) && (
            <p role="alert" className="error">
              {String(settings.error || save.error)}
            </p>
          )}
          <Dialog.Close asChild>
            <button className="dialog-close">閉じる</button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
