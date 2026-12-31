import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "../ipc";
import { shortcutGroups } from "../actions";
import type { ReactNode } from "react";
import type { Icon } from "../ui/Icon";
import type { AppSettings } from "../generated/AppSettings";
import { CollectorSettings } from "../app/Collector";
import { CacheSettings } from "./CacheSettings";
import { AppVersion } from "../ui/AppVersion";
import { usePluginCenter } from "../plugins/pluginCenterStore";
import { sidebarRows } from "../sidebar/rows";
import { fixedViews } from "../sidebar/ViewsMenu";
import { Check, Choice, Group, Select, Switch } from "./controls";
import { useSettings, withValue, type Section } from "./settingsStore";

export type Edit = <S extends Section, K extends keyof AppSettings[S]>(
  section: S,
  key: K,
  value: AppSettings[S][K],
) => void;

type Context = {
  draft: AppSettings;
  edit: Edit;
  editLayout: (
    patch: Partial<Pick<AppSettings, "paneLayout" | "explorerPosition">>,
  ) => void;
  onError: (message: string) => void;
};

type Category = {
  id: string;
  label: string;
  icon: React.ComponentProps<typeof Icon>["name"];
  /** Starts a new block in the list, as Eagle separates its groups. */
  divider?: boolean;
  /** Words the search box finds this category by (its item labels). */
  keywords: string[];
  render: (context: Context) => ReactNode;
};

/** The plugin center is a dialog of its own: this one closes first. */
function openPlugins(category: "all" | "dev") {
  useSettings.getState().close();
  usePluginCenter.getState().show(category);
}

export const categories: Category[] = [
  {
    id: "general",
    label: "よく使う",
    icon: "settings",
    keywords: [
      "外観",
      "ズームレベル",
      "ペインの表示",
      "一覧の位置",
      "一覧のタブを有効にする",
      "ファイルビューアーのタブを有効にする",
      "サイドバーで数を表示",
      "起動",
      "ログイン時に自動的に起動する",
      "ウインドウ",
      "タスクトレイ",
    ],
    render: ({ draft, edit, editLayout, onError }) => (
      <>
        <Group title="外観">
          <Select
            label="ズームレベル"
            value={draft.general.zoom}
            options={[80, 90, 100, 110, 125, 150].map((v) => ({
              value: v,
              label: `${v}%`,
            }))}
            onChange={(v) => edit("general", "zoom", v)}
          />
          <Check
            label="サイドバーで数を表示"
            checked={draft.general.showCounts}
            onChange={(v) => edit("general", "showCounts", v)}
          />
          <Select
            label="ペインの表示"
            value={draft.paneLayout}
            options={[
              { value: "three", label: "3ペイン" },
              { value: "four", label: "4ペイン" },
            ]}
            onChange={(paneLayout) => editLayout({ paneLayout })}
          />
          <Select
            label="一覧の位置（4ペイン）"
            value={draft.explorerPosition}
            options={[
              { value: "left", label: "ビューアーの左" },
              { value: "right", label: "ビューアーの右" },
              { value: "top", label: "ビューアーの上" },
              { value: "bottom", label: "ビューアーの下" },
            ]}
            onChange={(explorerPosition) => editLayout({ explorerPosition })}
          />
          <Check
            label="一覧のタブを有効にする"
            checked={draft.general.explorerTabs}
            onChange={(v) => edit("general", "explorerTabs", v)}
          />
          <Check
            label="ファイルビューアーのタブを有効にする（4ペイン）"
            checked={draft.general.readerTabs}
            disabled={draft.paneLayout !== "four"}
            onChange={(v) => edit("general", "readerTabs", v)}
          />
        </Group>
        <Group title="Windows から開く">
          <Select
            label="外部ファイルの表示先"
            value={draft.general.externalSeparateWindow ? "window" : "main"}
            options={[
              { value: "main", label: "本体" },
              { value: "window", label: "別ウインドウ" },
            ]}
            onChange={(value) => edit("general", "externalSeparateWindow", value === "window")}
          />
          <p>{draft.general.externalImportDirectory || "ドキュメント\\EagleClone\\インポート"}</p>
          <button onClick={() => void open({ directory: true }).then((folder) => {
            if (typeof folder === "string") edit("general", "externalImportDirectory", folder);
          }).catch((error) => onError(String(error)))}>インポート先を選ぶ</button>
          <button onClick={() => edit("general", "externalImportDirectory", "")}>既定の場所に戻す</button>
          <button onClick={() => void invoke("set_file_associations", { enabled: true }).catch((error) => onError(String(error)))}>候補を登録・更新</button>
          <button onClick={() => void invoke("set_file_associations", { enabled: false }).catch((error) => onError(String(error)))}>候補登録を解除</button>
          <button onClick={() => void invoke("open_default_apps").catch((error) => onError(String(error)))}>Windows の既定のアプリを開く</button>
        </Group>
        <Group title="起動とウインドウ">
          <Check
            label="ログイン時に自動的に起動する（タスクトレイに収納した状態で始まります）"
            checked={draft.general.autostart}
            onChange={(v) => edit("general", "autostart", v)}
          />
          <Check
            label="✕で閉じたときにタスクトレイに収納する（オフにすると終了します）"
            checked={draft.general.closeToTray}
            onChange={(v) => edit("general", "closeToTray", v)}
          />
        </Group>
      </>
    ),
  },
  {
    id: "sidebar",
    label: "サイドバー",
    icon: "sidebar",
    keywords: [
      "ダブルクリック",
      "開く/閉じる",
      "フォルダを編集",
      "サイドバーで表示する項目",
      ...sidebarRows.map((r) => r.label),
    ],
    render: ({ draft, edit }) => (
      <>
        <Group title="フォルダのダブルクリック">
          <Choice
            label="ダブルクリック"
            value={draft.sidebar.folderDoubleClick}
            options={[
              { value: "edit", label: "フォルダを編集" },
              { value: "toggle", label: "開く/閉じる" },
            ]}
            onChange={(v) => edit("sidebar", "folderDoubleClick", v)}
          />
        </Group>
        <Group title="サイドバーで表示する項目：">
          <div className="settings-columns">
            {sidebarRows
              .filter(({ view }) => view !== "trash")
              .map(({ view, label }) => {
                const fixed = fixedViews.has(view);
                return (
                  <Check
                    key={view}
                    label={label}
                    disabled={fixed}
                    checked={fixed || !draft.sidebar.hidden.includes(view)}
                    onChange={(shown) =>
                      edit(
                        "sidebar",
                        "hidden",
                        shown
                          ? draft.sidebar.hidden.filter((v) => v !== view)
                          : [...draft.sidebar.hidden, view],
                      )
                    }
                  />
                );
              })}
            <Check label="ゴミ箱" checked disabled onChange={() => {}} />
          </div>
        </Group>
      </>
    ),
  },
  {
    id: "controls",
    label: "コントロール",
    icon: "mouse",
    keywords: [
      "マウス",
      "ホイール",
      "ズーム",
      "ホバー",
      "アニメーション",
      "ダブルクリック",
      "既定のアプリで開く",
      "キーボード",
      "Spaceキー",
      "プレビュー",
      "スクロール",
    ],
    render: ({ draft, edit }) => (
      <>
        <Group title="マウス">
          <Choice
            label="Ctrl＋ホイール"
            value={draft.controls.wheelZoom ? "zoom" : "none"}
            options={[
              { value: "zoom", label: "サムネイルを拡大/縮小" },
              { value: "none", label: "何もしない" },
            ]}
            onChange={(v) => edit("controls", "wheelZoom", v === "zoom")}
          />
          <Choice
            label="ホバー再生"
            value={draft.controls.hoverAnimation ? "on" : "off"}
            options={[
              { value: "on", label: "有効化" },
              { value: "off", label: "無効化" },
            ]}
            onChange={(v) => edit("controls", "hoverAnimation", v === "on")}
          />
          <Choice
            label="ダブルクリック"
            value={draft.controls.doubleClick}
            options={[
              { value: "preview", label: "EagleClone で開く" },
              { value: "default_app", label: "既定のアプリで開く" },
            ]}
            onChange={(v) => edit("controls", "doubleClick", v)}
          />
        </Group>
        <Group title="キーボード">
          <Choice
            label="Space キー"
            value={draft.controls.space}
            options={[
              { value: "preview", label: "プレビュー" },
              { value: "scroll", label: "リストをスクロール" },
            ]}
            onChange={(v) => edit("controls", "space", v)}
          />
        </Group>
      </>
    ),
  },
  {
    id: "preview",
    label: "プレビュー",
    icon: "eye",
    keywords: [
      "画像",
      "拡大中の画像",
      "画素化",
      "スムーズ",
      "透明",
      "グリッド",
      "ビデオ",
      "自動再生",
      "ループ",
      "画像・動画の表示先",
      "ビューアーに表示",
    ],
    render: ({ draft, edit }) => (
      <>
        <Group title="画像・動画の表示先">
          <Choice
            label="表示先"
            value={draft.preview.mediaDisplay}
            options={[
              { value: "overlay", label: "プレビュー表示" },
              { value: "viewer", label: "ビューアーに表示" },
            ]}
            onChange={(v) => edit("preview", "mediaDisplay", v)}
          />
        </Group>
        <Group title="画像">
          <Choice
            label="拡大中の画像"
            value={draft.preview.smoothing}
            options={[
              { value: "pixelated", label: "画素化" },
              { value: "smooth", label: "スムーズ" },
            ]}
            onChange={(v) => edit("preview", "smoothing", v)}
          />
          <Choice
            label="透明エリア"
            value={draft.preview.transparencyGrid ? "grid" : "none"}
            options={[
              { value: "grid", label: "グリッドの表示" },
              { value: "none", label: "グリッドの非表示" },
            ]}
            onChange={(v) => edit("preview", "transparencyGrid", v === "grid")}
          />
        </Group>
        <Group title="ビデオ">
          <Check
            label="自動再生する"
            checked={draft.preview.videoAutoplay}
            onChange={(v) => edit("preview", "videoAutoplay", v)}
          />
          <Check
            label="30 秒以下の動画をループする"
            checked={draft.preview.loopShortVideos}
            onChange={(v) => edit("preview", "loopShortVideos", v)}
          />
        </Group>
      </>
    ),
  },
  {
    id: "capture",
    label: "スクリーンショット",
    icon: "camera",
    keywords: ["スクリーンショット", "クリップボード", "Screenshot", "タグ"],
    render: ({ draft, edit }) => (
      <Group title="スクリーンショットのオプション">
        <Check
          label="自動的に「Screenshot」タグを追加（画面の撮影と画像の貼り付け）"
          checked={draft.capture.autoTag}
          onChange={(v) => edit("capture", "autoTag", v)}
        />
      </Group>
    ),
  },
  {
    id: "shortcuts",
    label: "ショートカット",
    icon: "keyboard",
    keywords: shortcutGroups.flatMap((g) => g.items.map(([label]) => label)),
    render: () => (
      <>
        <p className="settings-note">
          今使えるキー操作の一覧です。割り当ての変更にはまだ対応していません。
        </p>
        {shortcutGroups.map((group) => (
          <Group
            key={group.title}
            title={`${group.title} (${group.items.length})`}
          >
            <dl className="settings-shortcuts">
              {group.items.map(([label, keys]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{keys}</dd>
                </div>
              ))}
            </dl>
          </Group>
        ))}
      </>
    ),
  },
  {
    id: "notifications",
    label: "通知",
    icon: "bell",
    divider: true,
    keywords: ["通知", "ポップアップ", "ブラウザ拡張で追加したときに通知する"],
    render: ({ draft, edit }) => (
      <Group
        title="ポップアップ"
        aside={
          <Switch
            label="ブラウザ拡張で追加したときに通知する"
            checked={draft.notifications.collector}
            onChange={(v) => edit("notifications", "collector", v)}
          />
        }
      >
        <Check
          label="ブラウザ拡張で追加したときに通知する"
          checked={draft.notifications.collector}
          onChange={(v) => edit("notifications", "collector", v)}
        />
        <Check
          label="エラー（常に表示します）"
          checked
          disabled
          onChange={() => {}}
        />
      </Group>
    ),
  },
  {
    id: "collector",
    label: "ブラウザー収集",
    icon: "globe",
    keywords: [
      "ブラウザー",
      "拡張機能",
      "Chrome",
      "Edge",
      "保存先",
      "連携",
      "受信の履歴",
    ],
    render: ({ onError }) => <CollectorSettings onError={onError} />,
  },
  {
    id: "cache",
    label: "キャッシュ",
    icon: "database",
    keywords: ["キャッシュ", "サムネイル", "削除"],
    render: () => <CacheSettings />,
  },
  {
    id: "plugins",
    label: "プラグイン",
    icon: "puzzle",
    divider: true,
    keywords: ["プラグイン", "プラグインセンター", "開発者", "DevTools"],
    render: () => (
      <Group title="プラグイン">
        <p className="settings-note">
          プラグインの追加・オンオフ・開発用フォルダの読み込みは、プラグインセンターで行います。
        </p>
        <div className="collection-actions">
          <button type="button" onClick={() => openPlugins("all")}>
            プラグインセンターを開く
          </button>
          <button type="button" onClick={() => openPlugins("dev")}>
            開発者オプション
          </button>
        </div>
      </Group>
    ),
  },
  {
    id: "about",
    label: "情報",
    icon: "info",
    keywords: ["このアプリについて", "バージョン", "版", "EagleClone"],
    render: () => (
      <Group title="このアプリについて">
        <p className="settings-note">
          <AppVersion />
        </p>
      </Group>
    ),
  },
];

/** Categories whose name or items contain `query` (all when empty). */
export function matchCategories(query: string, list = categories) {
  const words = query.trim().toLowerCase();
  if (!words) return list;
  return list.filter((c) =>
    [c.label, ...c.keywords].some((k) => k.toLowerCase().includes(words)),
  );
}

export { withValue };
