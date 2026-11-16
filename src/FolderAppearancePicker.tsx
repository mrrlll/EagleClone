import { lazy, Suspense, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Theme, EmojiStyle } from "emoji-picker-react";
import {
  folderSymbols,
  useFolderAppearance,
  FolderSymbol,
  resolveAppearance,
  type FolderAppearance,
} from "./folderAppearance";
import { Icon } from "./Icon";
const EmojiPicker = lazy(() => import("emoji-picker-react"));
const colors = [
  "#b9bec6",
  "#f06d6d",
  "#e9aa66",
  "#e8cd68",
  "#74c78c",
  "#5fc5bf",
  "#6baee8",
  "#aa91db",
  "#e99cc8",
];
export function FolderAppearancePicker({
  id,
  descendant,
  onClose,
}: {
  id: string;
  /** Whether a key is one of this folder's subfolders (at any depth). */
  descendant: (key: string) => boolean;
  onClose: () => void;
}) {
  const previous = useFolderAppearance.getState().items[id];
  // A folder without its own starts from the one it takes from above.
  const shown =
    previous ?? resolveAppearance(useFolderAppearance.getState().items, id);
  const [value, setValue] = useState<FolderAppearance>(
      shown
        ? { symbol: shown.symbol, color: shown.color, emoji: shown.emoji }
        : { symbol: "folder", color: colors[0] },
    ),
    [tab, setTab] = useState<"basic" | "emoji">("basic"),
    // On unless this folder was set for itself only.
    [subfolders, setSubfolders] = useState(previous?.subfolders ?? true);
  /** With subfolders on, their own appearances give way to this one. */
  const apply = (next: FolderAppearance | null) => {
    useFolderAppearance
      .getState()
      .set(
        id,
        next && { ...next, subfolders },
        subfolders ? descendant : undefined,
      );
    onClose();
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog appearance-picker">
          <Dialog.Title>フォルダアイコン</Dialog.Title>
          <Dialog.Description>
            基本アイコンは色を選べます。絵文字は元の色で表示します。
          </Dialog.Description>
          <div className="appearance-tabs">
            <button
              aria-pressed={tab === "basic"}
              onClick={() => setTab("basic")}
            >
              基本アイコン
            </button>
            <button
              aria-pressed={tab === "emoji"}
              onClick={() => setTab("emoji")}
            >
              絵文字
            </button>
          </div>
          {tab === "basic" ? (
            <>
              <div className="appearance-symbols">
                {folderSymbols.map((symbol) => (
                  <button
                    key={symbol}
                    aria-label={`アイコン ${symbol}`}
                    aria-pressed={!value.emoji && value.symbol === symbol}
                    onClick={() =>
                      setValue({ ...value, symbol, emoji: undefined })
                    }
                  >
                    <Icon name={symbol} style={{ color: value.color }} />
                  </button>
                ))}
              </div>
              <div className="appearance-colors" aria-label="アイコンの色">
                {colors.map((color) => (
                  <button
                    key={color}
                    aria-label={`色 ${color}`}
                    aria-pressed={!value.emoji && value.color === color}
                    style={{ background: color }}
                    onClick={() =>
                      setValue({ ...value, color, emoji: undefined })
                    }
                  />
                ))}
                <input
                  aria-label="カスタムカラー"
                  type="color"
                  value={value.color}
                  onChange={(event) =>
                    setValue({
                      ...value,
                      color: event.target.value,
                      emoji: undefined,
                    })
                  }
                />
              </div>
            </>
          ) : (
            <Suspense fallback={<p>絵文字を準備しています…</p>}>
              <EmojiPicker
                theme={Theme.DARK}
                emojiStyle={EmojiStyle.NATIVE}
                width="100%"
                height={350}
                lazyLoadEmojis
                searchPlaceholder="絵文字を検索"
                onEmojiClick={(entry) =>
                  setValue({ ...value, emoji: entry.emoji })
                }
              />
            </Suspense>
          )}
          <div className="appearance-preview">
            プレビュー{" "}
            <span style={{ color: value.color }}>
              {value.emoji || <Icon name={value.symbol} />}
            </span>
          </div>
          <label className="appearance-subfolders">
            <input
              type="checkbox"
              checked={subfolders}
              onChange={(event) => setSubfolders(event.target.checked)}
            />
            サブフォルダにも同じアイコン・カラーを使う
          </label>
          <div className="context-dialog-actions">
            <button onClick={() => apply(null)}>初期状態に戻す</button>
            <button onClick={onClose}>キャンセル</button>
            <button onClick={() => apply(value)}>適用</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
