import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../ipc";
import { formatFileSize } from "../format";
import type { Asset } from "../generated/Asset";
import { Icon } from "../ui/Icon";
import "./htmlReader.css";

type Status = {
  session?: string;
  keep?: boolean;
  remember?: boolean;
  size?: number;
  event?: string;
  text?: string;
  matches?: number;
  zoom?: number;
  find?: [string, number];
  stopped?: boolean;
  generations?: {
    id: string;
    revision: string;
    size: number;
    created: number;
  }[];
};

export default function HtmlReader({
  asset,
  onClose,
}: {
  asset: Asset;
  onClose: () => void;
}) {
  const [available, setAvailable] = useState(false);
  const [session, setSession] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [keep, setKeep] = useState(false);
  const [remember, setRemember] = useState(false);
  const [size, setSize] = useState(0);
  const [generation, setGeneration] = useState("");
  const [generations, setGenerations] = useState<
    NonNullable<Status["generations"]>
  >([]);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<number>();
  const [zoom, setZoom] = useState(1);
  const [status, setStatus] = useState<Status>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const active = useRef<string | undefined>(undefined);
  const pending = useRef(false);
  const mounted = useRef(true);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let disposed = false;
    const owner = getCurrentWebviewWindow().label;
    const listener = listen<{ assetId: string; owner: string }>(
      "html-moved",
      (event) => {
        if (
          !disposed &&
          event.payload.assetId === asset.id &&
          event.payload.owner === owner
        ) {
          active.current = undefined;
          close.current();
        }
      },
    );
    return () => {
      disposed = true;
      void listener.then((stop) => stop());
    };
  }, [asset.id]);

  useEffect(() => {
    mounted.current = true;
    void invoke("html_preview_available").then((enabled) => {
      if (!mounted.current) return;
      setAvailable(enabled);
      if (enabled)
        void native("preference")
          .then((value) => {
            if (mounted.current && !active.current) {
              setKeep(value?.keep ?? false);
              setRemember(value?.remember ?? false);
              setSize(value?.size ?? 0);
              setGenerations(value?.generations ?? []);
            }
          })
          .catch(() => undefined);
    });
    return () => {
      mounted.current = false;
      const current = active.current;
      active.current = undefined;
      if (pending.current) void native("cancel-start").catch(() => undefined);
      if (current)
        void invoke("html_preview", {
          assetId: asset.id,
          operation: "stop",
          session: current,
          options: null,
        }).catch(() => undefined);
    };
  }, [asset.id]);

  function native(
    operation: string,
    options: unknown = null,
    token = active.current,
  ) {
    return invoke("html_preview", {
      assetId: asset.id,
      operation,
      session: token,
      options,
    }) as Promise<Status | null>;
  }

  async function action(operation: string, options?: unknown) {
    if (pending.current) return;
    setError(undefined);
    if (operation === "find") setMatches(undefined);
    pending.current = true;
    setBusy(true);
    try {
      const result = await native(operation, options);
      if (result?.stopped) {
        active.current = undefined;
        setSession(undefined);
      }
      if (result?.remember !== undefined) setRemember(result.remember);
      if (result?.stopped && result.text) setError(result.text);
      if (result?.session) {
        if (!mounted.current) {
          await native("stop", null, result.session);
          return;
        }
        active.current = result.session;
        setLoaded(false);
        setSession(result.session);
        setKeep(result.keep ?? false);
        setZoom(result.zoom ?? 1);
        setMatches(result.find?.[1]);
        if (operation === "start") {
          setQuery(result.find?.[0] ?? "");
          setSearch(Boolean(result.find));
        }
        setStatus({});
      }
      if (operation === "find") setMatches(result?.matches ?? 0);
      if (operation === "clear" || operation === "clear-generation") {
        const preferences = await native("preference");
        setKeep(preferences?.keep ?? false);
        setRemember(preferences?.remember ?? false);
        setSize(preferences?.size ?? 0);
        setGenerations(preferences?.generations ?? []);
        setGeneration("");
      }
    } catch (failure) {
      if (operation === "revoke") {
        const permission = await native("remember-status").catch(() => null);
        if (mounted.current && permission?.remember !== undefined)
          setRemember(permission.remember);
      }
      if (mounted.current) setError(String(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function stopAndClose() {
    const token = active.current;
    active.current = undefined;
    if (pending.current) await native("cancel-start").catch(() => undefined);
    if (token) {
      setSession(undefined);
      await native("stop", null, token).catch(() => undefined);
    }
    close.current();
  }

  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let working = false;
    let last = "";
    let checked = 0;
    async function sync() {
      if (stopped || working || pending.current || !container.current) return;
      working = true;
      try {
        const hidden =
          document.hidden ||
          [
            ...document.querySelectorAll(
              '[role="menu"], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-context-menu-root], .catalog-context-menu',
            ),
          ].some(
            (overlay) =>
              overlay.checkVisibility({
                checkOpacity: true,
                checkVisibilityCSS: true,
                contentVisibilityAuto: true,
              }) && overlay.getClientRects().length > 0,
          );
        const bounds = container.current.getBoundingClientRect();
        const scale = window.devicePixelRatio;
        const rect = {
          x: Math.round(bounds.left * scale),
          y: Math.round(bounds.top * scale),
          width: hidden ? 0 : Math.round(bounds.width * scale),
          height: hidden ? 0 : Math.round(bounds.height * scale),
        };
        const key = JSON.stringify(rect);
        const now = performance.now();
        if (last !== key || now - checked > 800) {
          const placement = await native("mount", rect, session);
          if (
            !stopped &&
            active.current === session &&
            placement?.event === "ready"
          )
            setLoaded(true);
          last = key;
        }
        if (now - checked > 800) {
          checked = now;
          const update = await native("status", null, session);
          if (!stopped && active.current === session && update) {
            if (update.event === "search-focus") {
              setSearch(true);
              requestAnimationFrame(() => searchInput.current?.focus());
            } else if (update.event === "escape") {
              setSearch(false);
              await native("find", { text: "" });
              closeButton.current?.focus();
            } else if (update.event === "frame-focus") {
              closeButton.current?.focus();
            } else if (
              update.event === "find-next" ||
              update.event === "find-previous"
            ) {
              await native(update.event);
            } else if (update.event === "output-failed") {
              setError("作品の生成物を受け取れませんでした。");
            } else {
              setStatus(update);
            }
          }
        }
      } catch (failure) {
        if (!stopped && active.current === session) {
          active.current = undefined;
          void native("stop", null, session).catch(() => undefined);
          setSession(undefined);
          setError(String(failure));
        }
      } finally {
        working = false;
      }
    }
    const timer = window.setInterval(() => void sync(), 100);
    const overlays = new MutationObserver(() => void sync());
    overlays.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "hidden",
        "class",
        "open",
        "style",
        "data-state",
        "aria-expanded",
      ],
    });
    document.addEventListener("visibilitychange", sync);
    const observer = new ResizeObserver(() => void sync());
    if (container.current) observer.observe(container.current);
    void sync();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      overlays.disconnect();
      document.removeEventListener("visibilitychange", sync);
      observer.disconnect();
    };
  }, [session, asset.id]);

  function updateZoom(value: number) {
    const next = Math.min(3, Math.max(0.5, value));
    setZoom(next);
    void action("zoom", { number: next });
  }

  return (
    <section
      className="html-reader"
      aria-label="HTML ビューアー"
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f" &&
          session
        ) {
          event.preventDefault();
          event.stopPropagation();
          setSearch(true);
          requestAnimationFrame(() => searchInput.current?.focus());
        }
        if (event.key === "Escape" && search) {
          event.preventDefault();
          event.stopPropagation();
          setSearch(false);
          void action("find", { text: "" });
        }
      }}
    >
      <div className="html-reader-toolbar">
        <span>
          {available ? "HTML · 隔離試験中" : "HTML · 内蔵表示は検証中"}
        </span>
        {session && (
          <>
            <button
              disabled={busy}
              onClick={() => void action("back")}
              aria-label="戻る"
            >
              ‹
            </button>
            <button
              disabled={busy}
              onClick={() => void action("forward")}
              aria-label="進む"
            >
              ›
            </button>
            <button disabled={busy} onClick={() => void action("reload")}>
              再読み込み
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setSearch(!search);
                requestAnimationFrame(() => searchInput.current?.focus());
              }}
            >
              検索
            </button>
            <button
              disabled={busy}
              onClick={() => updateZoom(zoom - 0.1)}
              aria-label="縮小"
            >
              −
            </button>
            <button disabled={busy} onClick={() => updateZoom(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <button
              disabled={busy}
              onClick={() => updateZoom(zoom + 0.1)}
              aria-label="拡大"
            >
              ＋
            </button>
            <button
              disabled={busy}
              onClick={() => void action("materials", { remember })}
            >
              素材を追加
            </button>
            <label>
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />
              許可を記憶
            </label>
            <button disabled={busy} onClick={() => void action("revoke")}>
              素材許可を取消
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void action("retention", { keep: !keep, remember })
              }
            >
              {keep ? "一時保存に戻す" : "次回もデータを保持"}
            </button>
            <button disabled={busy} onClick={() => void action("arm-output")}>
              次の保存を許可
            </button>
          </>
        )}
        <button
          ref={closeButton}
          className="html-reader-close"
          onClick={() => void stopAndClose()}
          aria-label="HTML を閉じる"
        >
          <Icon name="close" />
        </button>
      </div>
      {error && (
        <p role="alert" className="html-reader-message">
          {error}
        </p>
      )}
      {session ? (
        <>
          {search && (
            <form
              className="html-reader-toolbar"
              onSubmit={(event) => {
                event.preventDefault();
                void action("find", { text: query });
              }}
            >
              <input
                ref={searchInput}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="作品内を検索"
                aria-label="作品内を検索"
                maxLength={128}
              />
              <button disabled={busy} type="submit">
                検索
              </button>
              <button
                disabled={busy}
                type="button"
                onClick={() => void action("find-previous")}
              >
                前へ
              </button>
              <button
                disabled={busy}
                type="button"
                onClick={() => void action("find-next")}
              >
                次へ
              </button>
              {matches !== undefined && <span role="status">{matches}件</span>}
            </form>
          )}
          {status.event === "input" && (
            <div className="html-reader-toolbar">
              <span>選んだファイルの内容は作品が保存できます。</span>
              <button disabled={busy} onClick={() => void action("input")}>
                入力ファイルを1件選ぶ
              </button>
              <button
                disabled={busy}
                onClick={() => void action("input-cancel")}
              >
                入力を取り消す
              </button>
            </div>
          )}
          {status.event === "external-link" && (
            <div className="html-reader-toolbar">
              <button
                disabled={busy}
                onClick={() => void action("external-link")}
              >
                外部リンクを確認
              </button>
            </div>
          )}
          {status.event?.startsWith("output:") && (
            <div className="html-reader-toolbar">
              <button
                disabled={busy}
                onClick={() => void action("save-output")}
              >
                生成物を保存
              </button>
            </div>
          )}
          {!!status.matches && status.text && (
            <div
              className="html-reader-message"
              role="status"
              title={status.text}
            >
              未許可の素材 {status.matches}件
            </div>
          )}
          <div
            className="html-reader-surface"
            data-ready={loaded}
            ref={container}
          />
        </>
      ) : (
        <div className="html-reader-placeholder">
          <Icon name="html" />
          <span>{asset.name}</span>
          {asset.missing ? (
            <p>参照先を確認できません。</p>
          ) : available ? (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={keep}
                  onChange={(event) => setKeep(event.target.checked)}
                />
                次回もデータを保持
              </label>
              <button
                disabled={busy}
                onClick={() =>
                  void action("start", {
                    keep,
                    generation: generation || undefined,
                  })
                }
              >
                HTML を実行
              </button>
              {size > 0 && <span>保存済み {formatFileSize(size)}</span>}
              {generations.length > 0 && (
                <>
                  <label>
                    保存世代
                    <select
                      aria-label="保存世代"
                      value={generation}
                      onChange={(event) => {
                        setGeneration(event.target.value);
                        if (event.target.value) setKeep(true);
                      }}
                    >
                      <option value="">一致する版の最新世代</option>
                      {generations.map((saved) => (
                        <option
                          key={saved.id}
                          value={saved.id}
                          title={saved.id}
                        >
                          {saved.id.slice(0, 8)} ·{" "}
                          {saved.created > 0
                            ? new Date(saved.created * 1000).toLocaleString(
                                "ja-JP",
                                {
                                  timeZone: "UTC",
                                  timeZoneName: "short",
                                },
                              )
                            : "日時の記録なし"}{" "}
                          · {saved.revision ?? "版の記録なし"} ·{" "}
                          {formatFileSize(saved.size)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {generation && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void action("clear-generation", { generation })
                      }
                    >
                      選択した世代を消去
                    </button>
                  )}
                </>
              )}
              <button disabled={busy} onClick={() => void action("clear")}>
                作品データと許可を消去
              </button>
            </>
          ) : (
            <p>通常版では HTML の内蔵表示を利用できません。</p>
          )}
        </div>
      )}
    </section>
  );
}
