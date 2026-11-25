import { shouldIgnoreKey } from "./keyboard";
type KeyEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
> &
  Partial<
    Pick<KeyboardEvent, "code" | "isComposing" | "repeat" | "defaultPrevented">
  >;

const primary = (e: KeyEvent) => e.ctrlKey || e.metaKey;
const altArrow = (key: string) => (e: KeyEvent) =>
  e.key === key && e.altKey && !primary(e) && !e.shiftKey;
const bare = (key: string) => (e: KeyEvent) =>
  e.key.toLowerCase() === key &&
  !primary(e) &&
  !e.shiftKey &&
  !e.altKey &&
  !e.repeat;
const shifted = (key: string) => (e: KeyEvent) =>
  e.key.toLowerCase() === key && e.shiftKey && !primary(e) && !e.altKey;

export const actions = {
  search: {
    description: "検索欄に移動",
    label: "検索欄に移動",
    id: "focus-search",
    shortcut: "Ctrl + F / /",
    when: (e: KeyEvent) =>
      !e.altKey &&
      !e.shiftKey &&
      ((primary(e) && e.key.toLowerCase() === "f") ||
        (!primary(e) && e.key === "/")),
  },
  rate: {
    description: "選択したファイルの評価を設定（0 で解除）",
    shortcut: "0〜5",
    when: (e: KeyEvent) =>
      !primary(e) &&
      !e.altKey &&
      !e.shiftKey &&
      !e.repeat &&
      /^[0-5]$/.test(e.key),
  },
  undo: {
    description: "直前の操作を元に戻す",
    label: "直前の操作を元に戻す",
    id: "undo-library",
    shortcut: "Ctrl + Z",
    when: (e: KeyEvent) =>
      primary(e) &&
      !e.altKey &&
      !e.shiftKey &&
      !e.repeat &&
      e.key.toLowerCase() === "z",
  },
  preview: {
    description: "プレビュー（ポインタの下、または選択中のもの）",
    shortcut: "Space",
    when: (e: KeyEvent) => e.code === "Space",
  },
  open: {
    description: "選択中のものを開く",
    shortcut: "Enter",
    when: (e: KeyEvent) => e.key === "Enter",
  },
  selectAll: {
    description: "すべて選択",
    shortcut: "Ctrl + A",
    when: (e: KeyEvent) => primary(e) && e.key.toLowerCase() === "a",
  },
  trash: {
    description: "ライブラリから外す（ゴミ箱へ）",
    label: "ライブラリから外す（ゴミ箱へ）",
    id: "library-trash",
    shortcut: "Delete",
    when: (e: KeyEvent) => e.key === "Delete",
  },
  shuffle: {
    description: "ランダムで並べ直す（ランダム表示中）",
    shortcut: "R",
    when: (e: KeyEvent) => !e.altKey && e.key.toLowerCase() === "r",
  },
  back: {
    description: "前／次の場所へ（戻る／進む）",
    shortcut: "Alt + ←",
    when: altArrow("ArrowLeft"),
  },
  forward: {
    description: "次の場所へ進む",
    shortcut: "→",
    when: altArrow("ArrowRight"),
  },
  up: {
    description: "上の階層へ",
    shortcut: "Alt + ↑",
    when: altArrow("ArrowUp"),
  },
  rename: {
    description: "名前を変更",
    label: "名前を変更…",
    id: "rename",
    shortcut: "F2",
    when: (e: KeyEvent) => e.key === "F2" && !e.shiftKey,
  },
  newFolder: {
    description: "新しいフォルダ",
    label: "新しいフォルダ",
    id: "new-folder",
    shortcut: "Ctrl + Shift + N",
    when: (e: KeyEvent) =>
      e.ctrlKey &&
      e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.repeat &&
      e.key.toLowerCase() === "n",
  },
  inspector: {
    description: "情報パネルを切り替え",
    label: "情報パネルを切り替え",
    id: "toggle-inspector",
    shortcut: "Ctrl + I",
    when: (e: KeyEvent) =>
      primary(e) &&
      !e.altKey &&
      !e.shiftKey &&
      !e.repeat &&
      e.key.toLowerCase() === "i",
  },
  inspectorTags: {
    description: "タグの入力へ移動",
    label: "タグの入力へ移動",
    id: "inspector-tags",
    shortcut: "T",
    when: bare("t"),
  },
  inspectorNote: {
    description: "メモへ移動",
    label: "メモへ移動",
    id: "inspector-note",
    shortcut: "M",
    when: bare("m"),
  },
  inspectorName: {
    description: "表示名へ移動",
    label: "表示名へ移動",
    id: "inspector-name",
    shortcut: "Shift + F2",
    when: (e: KeyEvent) =>
      e.key === "F2" && e.shiftKey && !primary(e) && !e.altKey && !e.repeat,
  },
  settings: {
    description: "環境設定",
    label: "環境設定",
    id: "settings",
    shortcut: "Ctrl + ,",
    when: (e: KeyEvent) => primary(e) && !e.shiftKey && e.key === ",",
  },
  // The audio player's keys work only while it is open.
  audioToggle: {
    description: "再生／一時停止",
    shortcut: "K",
    when: bare("k"),
  },
  audioBack: {
    description: "5 秒戻る",
    shortcut: "J",
    when: (e: KeyEvent) =>
      e.key.toLowerCase() === "j" && !primary(e) && !e.shiftKey && !e.altKey,
  },
  audioForward: {
    description: "5 秒進む",
    shortcut: "L",
    when: (e: KeyEvent) =>
      e.key.toLowerCase() === "l" && !primary(e) && !e.shiftKey && !e.altKey,
  },
  audioMute: {
    description: "ミュート／解除",
    shortcut: "Shift + M",
    when: (e: KeyEvent) => shifted("m")(e) && !e.repeat,
  },
  audioPrevious: {
    description: "前の音声",
    shortcut: "Shift + J",
    when: (e: KeyEvent) => shifted("j")(e) && !e.repeat,
  },
  audioNext: {
    description: "次の音声",
    shortcut: "Shift + L",
    when: (e: KeyEvent) => shifted("l")(e) && !e.repeat,
  },
  palette: {
    description: "コマンドパレット",
    shortcut: "Ctrl + K",
    when: (e: KeyEvent) =>
      e.ctrlKey &&
      !shouldIgnoreKey(
        e,
        "shiftKey",
        "altKey",
        "metaKey",
        "isComposing",
        "repeat",
        "defaultPrevented",
      ) &&
      e.key.toLowerCase() === "k",
  },
};

export function matchesShortcut(action: keyof typeof actions, event: KeyEvent) {
  return actions[action].when(event);
}

export function menuAction(
  action:
    | "rename"
    | "newFolder"
    | "trash"
    | "settings"
    | "search"
    | "undo"
    | "inspector"
    | "inspectorTags"
    | "inspectorNote"
    | "inspectorName",
  run: () => void | Promise<void>,
) {
  const { id, label, shortcut } = actions[action];
  return {
    id,
    label,
    shortcut: shortcut.includes("/") ? shortcut : shortcut.replaceAll(" ", ""),
    run,
  };
}

function shortcutRow(action: keyof typeof actions): [string, string] {
  const { description, shortcut } = actions[action];
  return [description, shortcut];
}

/** Keys that work today, grouped as in Eagle. Changing them comes later. */
export const shortcutGroups: { title: string; items: [string, string][] }[] = [
  {
    title: "一覧",
    items: [
      shortcutRow("search"),
      shortcutRow("rate"),
      shortcutRow("undo"),
      shortcutRow("preview"),
      shortcutRow("open"),
      ["前後のファイルへ移る", "← → ↑ ↓"],
      ["範囲を選ぶ", "Shift + 矢印"],
      ["選択を変えずに移る", "Ctrl + 矢印"],
      ["選択に加える／外す", "Ctrl + Space"],
      ["最初／最後へ", "Home / End"],
      shortcutRow("selectAll"),
      shortcutRow("trash"),
      ["選択を解除・閉じる", "Esc"],
      shortcutRow("shuffle"),
      [
        actions.back.description,
        actions.back.shortcut + " / " + actions.forward.shortcut,
      ],
      shortcutRow("up"),
      shortcutRow("rename"),
      shortcutRow("newFolder"),
      shortcutRow("inspectorTags"),
      shortcutRow("inspectorNote"),
      shortcutRow("inspectorName"),
      ["サムネイルの大きさ", "Ctrl + ホイール"],
      ["キーボードでドラッグを始める", "Ctrl + Shift + Space"],
    ],
  },
  {
    title: "プレビュー",
    items: [
      ["前／次のファイル", "← / →"],
      ["拡大／縮小", "+ / -"],
      ["画面に合わせる", "0 / F"],
      ["実寸", "1"],
      ["PDF の前／次のページ", "PageUp / PageDown"],
      ["PDF の最初／最後のページ", "Home / End"],
      ["PDF のページ番号を入力", "Ctrl+G"],
      ["PDF の前／次の検索結果", "Shift+F3 / F3"],
      ["閉じる", "Space / Esc"],
    ],
  },
  {
    title: "音声（プレイヤーが出ているとき）",
    items: [
      [
        actions.audioToggle.description,
        actions.audioToggle.shortcut + " / Space（再生中のファイルで）",
      ],
      [
        "5 秒戻る／進む",
        actions.audioBack.shortcut + " / " + actions.audioForward.shortcut,
      ],
      [
        "前／次の音声",
        actions.audioPrevious.shortcut + " / " + actions.audioNext.shortcut,
      ],
      shortcutRow("audioMute"),
      ["Space で始めた再生を止める", "Esc"],
      ["シークバーで 1 秒／10 秒", "← → / PageUp PageDown"],
      ["シークバーで最初／最後へ", "Home / End"],
    ],
  },
  {
    title: "アプリ",
    items: [
      shortcutRow("settings"),
      shortcutRow("palette"),
      shortcutRow("inspector"),
    ],
  },
];
