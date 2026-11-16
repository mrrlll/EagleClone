import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { openDialog } from "../openDialog";
import { Icon } from "../Icon";
import { invoke } from "../ipc";
import { ConfirmDialog, type ConfirmRequest } from "../app/ConfirmDialog";
import type { PluginInfo } from "../generated/PluginInfo";
import type { Selection } from "../generated/Selection";
import { PluginIcon } from "./PluginIcon";
import { runPlugin } from "./PluginPanel";
import { usePluginCenter } from "./pluginCenterStore";
import {
  categoryLabels,
  inCategory,
  runsPrograms,
  usePluginActions,
  usePlugins,
  type PluginCategory,
} from "./plugins";
import "./plugins.css";

const categories: (PluginCategory | "all")[] = [
  "all",
  "window",
  "format",
  "inspector",
  "service",
  "dev",
];
const label = (c: PluginCategory | "all") =>
  c === "all" ? "すべて" : c === "dev" ? "開発中" : categoryLabels[c];
const icons: Record<
  PluginCategory | "all",
  Parameters<typeof Icon>[0]["name"]
> = {
  all: "library",
  window: "grid",
  format: "collection",
  inspector: "sliders",
  service: "refresh",
  dev: "code",
};
/** What a plugin may be allowed (its permissions, and outside programs). */
const grants: Record<string, { label: string; note: string }> = {
  "library.read": {
    label: "ライブラリを読む",
    note: "ファイルの中身と、名前・タグ・フォルダなどの情報を読み取ります",
  },
  "library.write": {
    label: "ライブラリを変更",
    note: "名前・タグ・評価・メモを書き換え、ファイルを登録します",
  },
  network: { label: "ネットワーク", note: "ほかのサイトと通信します" },
  "files.write": {
    label: "ファイルを書き換える",
    note: "原本のファイルの中身を書き換え（元の内容は控えを残します）、同じフォルダに新しいファイルを作ります",
  },
  programs: {
    label: "外部プログラム",
    note: "サムネイルを作るために外部のプログラムを実行します",
  },
};
const grantLabel = (grant: string) => grants[grant]?.label ?? grant;

/** What turning the plugin on agrees to (as `requested_grants` in Rust). */
function requestedGrants(plugin: PluginInfo) {
  return [
    ...plugin.manifest.permissions,
    ...(runsPrograms(plugin) ? ["programs"] : []),
  ];
}
const sourceLabels = {
  builtin: "ビルトイン",
  user: "インストール済み",
  dev: "開発中",
} as const;

/**
 * Installed plugins and their switches, laid out like Eagle's plugin center:
 * kinds on the left, the list on the right. Plugins come from a folder or a
 * zip; nothing is downloaded. The 開発中 page links folders being developed.
 */
export function PluginCenter({
  selection,
  onError,
  onNotify,
}: {
  selection: Selection | null;
  onError: (message: string) => void;
  onNotify: (message: string) => void;
}) {
  const center = usePluginCenter();
  const plugins = usePlugins();
  const actions = usePluginActions();
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const category = center.category;
  const needle = query.trim().toLowerCase();
  const list = (plugins.data?.plugins ?? []).filter(
    (p) =>
      (category === "all" || inCategory(p, category)) &&
      (!needle ||
        p.manifest.name.toLowerCase().includes(needle) ||
        p.manifest.description.toLowerCase().includes(needle) ||
        p.manifest.id.includes(needle)),
  );
  const fail = (e: unknown) => onError(String(e));
  /**
   * Asks before an installed plugin gets what it asks for. After an update
   * asking for more, the new ones are marked.
   */
  const approval = (plugin: PluginInfo, added: boolean): ConfirmRequest => {
    const name = plugin.manifest.name;
    const asked = requestedGrants(plugin);
    const update = !added && plugin.unapproved.length < asked.length;
    return {
      title: added
        ? `${name}を追加しました。オンにしますか？`
        : update
          ? `${name}が新しい権限を求めています`
          : `${name}をオンにしますか？`,
      message: update
        ? "更新で求める権限が増えたため、オフにしています。オンにすると次のことを許可します。"
        : "オンにすると、このプラグインに次のことを許可します。作者を信頼できる場合だけオンにしてください。",
      items: asked.map((grant) => ({
        label:
          grantLabel(grant) +
          (update && plugin.unapproved.includes(grant) ? "（新規）" : ""),
        note: grants[grant]?.note,
      })),
      warning:
        asked.includes("library.read") && asked.includes("network")
          ? "ライブラリの内容を外部へ送ることもできる組み合わせです。"
          : undefined,
      action: "オンにする",
      run: () =>
        actions.setEnabled.mutateAsync({
          id: plugin.manifest.id,
          enabled: true,
        }),
    };
  };
  const toggle = (plugin: PluginInfo, enabled: boolean) => {
    if (enabled && plugin.unapproved.length)
      setConfirm(approval(plugin, false));
    else
      actions.setEnabled
        .mutateAsync({ id: plugin.manifest.id, enabled })
        .catch(fail);
  };
  const install = async (zip: boolean) => {
    const path = await openDialog(
      zip
        ? { filters: [{ name: "プラグイン", extensions: ["zip"] }] }
        : { directory: true },
    );
    if (typeof path !== "string") return;
    const id = await actions.install.mutateAsync(path);
    const added = (await invoke("list_plugins")).plugins.find(
      (p) => p.manifest.id === id,
    );
    // One asking for permissions stays off until the user agrees.
    if (added?.unapproved.length) setConfirm(approval(added, true));
    else onNotify(`プラグイン「${id}」を追加しました`);
  };
  return (
    <Dialog.Root
      open={center.open}
      onOpenChange={(open) => !open && center.close()}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="plugin-center" aria-describedby={undefined}>
          <nav className="plugin-center-nav">
            <Dialog.Title>プラグインセンター</Dialog.Title>
            <div className="plugin-center-search">
              <Icon name="search" />
              <input
                aria-label="プラグインを検索"
                placeholder="プラグインを検索..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {categories.map((c) => (
              <button
                key={c}
                className="nav-row"
                aria-current={category === c ? "page" : undefined}
                onClick={() => center.show(c)}
              >
                <Icon name={icons[c]} />
                {label(c)}
              </button>
            ))}
            <hr />
            <button
              className="nav-row"
              onClick={() => install(false).catch(fail)}
            >
              <Icon name="folder" />
              フォルダから追加…
            </button>
            <button
              className="nav-row"
              onClick={() => install(true).catch(fail)}
            >
              <Icon name="download" />
              zip から追加…
            </button>
            <button
              className="nav-row"
              onClick={() =>
                actions.reload
                  .mutateAsync()
                  .then(() => onNotify("プラグインを読み込み直しました"), fail)
              }
            >
              <Icon name="refresh" />
              読み込み直す
            </button>
          </nav>
          <section className="plugin-center-main">
            <header>
              <h2>{label(category)}</h2>
              <Dialog.Close asChild>
                <button aria-label="閉じる">
                  <Icon name="close" />
                </button>
              </Dialog.Close>
            </header>
            {category === "dev" && (
              <DeveloperOptions onError={onError} onNotify={onNotify} />
            )}
            <ul className="plugin-center-list" aria-label="プラグイン一覧">
              {list.map((plugin) => (
                <PluginRow
                  key={plugin.manifest.id}
                  plugin={plugin}
                  onToggle={(enabled) => toggle(plugin, enabled)}
                  onOpen={() =>
                    runPlugin(plugin, selection).then(
                      () => center.close(),
                      fail,
                    )
                  }
                  onRemove={() =>
                    setConfirm({
                      title:
                        plugin.source === "dev"
                          ? `${plugin.manifest.name}の読み込みをやめますか？`
                          : `${plugin.manifest.name}を削除しますか？`,
                      message:
                        plugin.source === "dev"
                          ? "開発用フォルダはそのまま残ります。"
                          : "プラグインのフォルダをごみ箱へ移動し、プラグインが保存したデータを消します。登録済みのファイルとタグは残ります。",
                      action:
                        plugin.source === "dev" ? "読み込みをやめる" : "削除",
                      run: () => actions.remove.mutateAsync(plugin.manifest.id),
                    })
                  }
                  onDevTools={() =>
                    invoke("open_plugin_devtools", {
                      id: plugin.manifest.id,
                    }).catch(fail)
                  }
                />
              ))}
              {list.length === 0 && (
                <li className="plugin-center-empty">
                  {needle
                    ? "一致するプラグインはありません"
                    : "プラグインはありません。フォルダや zip から追加できます。"}
                </li>
              )}
            </ul>
            {!!plugins.data?.problems.length && (
              <div className="plugin-problems" role="alert">
                <strong>読み込めなかったプラグイン</strong>
                <ul>
                  {plugins.data.problems.map((p) => (
                    <li key={p.dir + p.message}>
                      <code>{p.dir}</code>
                      <span>{p.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </Dialog.Content>
      </Dialog.Portal>
      {confirm && (
        <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      )}
    </Dialog.Root>
  );
}

function PluginRow({
  plugin,
  onToggle,
  onOpen,
  onRemove,
  onDevTools,
}: {
  plugin: PluginInfo;
  onToggle: (enabled: boolean) => void;
  onOpen: () => void;
  onRemove: () => void;
  onDevTools: () => void;
}) {
  const m = plugin.manifest;
  const kinds = (["window", "format", "inspector", "service"] as const).filter(
    (c) => inCategory(plugin, c),
  );
  const [showLog, setShowLog] = useState(false);
  const hasPages = !!(
    m.window ||
    m.service ||
    m.inspector ||
    m.formats.some((f) => f.viewer)
  );
  return (
    <li className="plugin-row" data-plugin-id={m.id}>
      <PluginIcon plugin={plugin} size={40} />
      <div className="plugin-row-text">
        <div className="plugin-row-title">
          <strong>{m.name}</strong>
          <small>{m.version}</small>
          <span className={`plugin-badge ${plugin.source}`}>
            {sourceLabels[plugin.source]}
          </span>
        </div>
        {m.description && <p>{m.description}</p>}
        <div className="plugin-row-meta">
          {m.author && <span>{m.author}</span>}
          {kinds.map((k) => (
            <span key={k} className="plugin-chip">
              {categoryLabels[k]}
            </span>
          ))}
          {m.formats.length > 0 && (
            <span className="plugin-chip">
              {m.formats.flatMap((f) => f.extensions).join(", ")}
            </span>
          )}
          {requestedGrants(plugin).map((g) => (
            <span
              key={g}
              className="plugin-chip permission"
              title={grants[g]?.note}
            >
              {grantLabel(g)}
            </span>
          ))}
          {!plugin.enabled && plugin.unapproved.length > 0 && (
            <span
              className="plugin-chip pending"
              title={`オンにすると許可します: ${plugin.unapproved.map(grantLabel).join("、")}`}
            >
              許可待ち
            </span>
          )}
        </div>
      </div>
      <div className="plugin-row-actions">
        {plugin.enabled && (m.window || m.service) && (
          <button onClick={onOpen}>{m.window ? "開く" : "実行"}</button>
        )}
        {plugin.source === "dev" &&
          plugin.enabled &&
          (m.window || m.service) && (
            <button onClick={onDevTools}>DevTools</button>
          )}
        {plugin.enabled && hasPages && (
          <button aria-pressed={showLog} onClick={() => setShowLog(!showLog)}>
            ログ
          </button>
        )}
        {plugin.source !== "builtin" && (
          <button className="plugin-remove" onClick={onRemove}>
            {plugin.source === "dev" ? "外す" : "削除"}
          </button>
        )}
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            aria-label={`${m.name}を有効にする`}
            checked={plugin.enabled}
            onChange={(e) => onToggle(e.target.checked)}
          />
          <span />
        </label>
      </div>
      {showLog && <PluginLogView id={m.id} />}
    </li>
  );
}

const time = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const pageLabels: Record<string, string> = {
  window: "ウィンドウ",
  service: "サービス",
  panel: "パネル",
};

/** What the plugin's pages logged lately (console and uncaught errors). */
function PluginLogView({ id }: { id: string }) {
  const logs = useQuery({
    queryKey: ["pluginLogs", id],
    queryFn: () => invoke("plugin_logs", { id }),
    refetchInterval: 1000,
  });
  const lines = logs.data ?? [];
  return (
    <div className="plugin-log" aria-label="プラグインのログ" role="log">
      {lines.length === 0 ? (
        <p className="plugin-log-empty">まだ何も記録されていません</p>
      ) : (
        lines.map((line, i) => (
          <div key={i} className={`plugin-log-line ${line.level}`}>
            <time>{time.format(line.time_ms)}</time>
            <span>{pageLabels[line.page] ?? line.page}</span>
            <code>{line.text}</code>
          </div>
        ))
      )}
    </div>
  );
}

/** Linking a folder being developed, or starting one from a template. */
function DeveloperOptions({
  onError,
  onNotify,
}: {
  onError: (message: string) => void;
  onNotify: (message: string) => void;
}) {
  const actions = usePluginActions();
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [kinds, setKinds] = useState<string[]>(["window"]);
  const fail = (e: unknown) => onError(String(e));
  const link = async () => {
    const path = await openDialog({ directory: true });
    if (typeof path !== "string") return;
    const added = await actions.addDev.mutateAsync(path);
    onNotify(`開発用に「${added}」を読み込みました`);
  };
  const create = async () => {
    const parent = await openDialog({ directory: true, title: "作成する場所" });
    if (typeof parent !== "string") return;
    const dir = await invoke("create_plugin_template", {
      parent,
      id: id.trim(),
      name: name.trim(),
      kinds,
    });
    await actions.reload.mutateAsync();
    onNotify(`ひな形を作成しました: ${dir}`);
    setId("");
    setName("");
  };
  return (
    <div className="plugin-dev">
      <p>
        開発中のフォルダはコピーせずにそのまま読み込みます。ファイルを直したら「読み込み直す」か、プラグインのウィンドウを再読み込み（F5）してください。
      </p>
      <div className="plugin-dev-actions">
        <button onClick={() => link().catch(fail)}>
          <Icon name="folder" />
          開発用フォルダを読み込む…
        </button>
      </div>
      <form
        className="plugin-template"
        onSubmit={(e) => {
          e.preventDefault();
          create().catch(fail);
        }}
      >
        <strong>ひな形から作る</strong>
        <label>
          名前
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
        <label>
          id
          <input
            value={id}
            placeholder="my-plugin"
            pattern="[a-z0-9][a-z0-9._\-]{0,63}"
            onChange={(e) => setId(e.target.value)}
            required
          />
        </label>
        <fieldset>
          {(["window", "service", "inspector"] as const).map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={kinds.includes(k)}
                onChange={(e) =>
                  setKinds(
                    e.target.checked
                      ? [...kinds, k]
                      : kinds.filter((x) => x !== k),
                  )
                }
              />
              {categoryLabels[k]}
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={!kinds.length}>
          作成先を選んで作成…
        </button>
      </form>
    </div>
  );
}
