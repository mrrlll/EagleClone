import { useReaderLoad } from "./readerLoad";
import { useReaderActivity } from "./readerActivity";
import { isUnregistered } from "../externalAsset";
import { queryKeys } from "../queryKeys";
import { isDialogOpen } from "../keyboard";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "../ipc";
import { Tabs } from "../ui/Tabs";
import type { Asset } from "../generated/Asset";
const sizes = [12, 18, 24, 36, 48, 60, 72, 96];
export default function FontReader({
  asset,
  onClose,
}: {
  asset: Asset;
  onClose?: () => void;
}) {
  const { active, autoFocus } = useReaderActivity();
  const root = useRef<HTMLElement>(null);
  const [tab, setTab] = useState("preview"),
    [text, setText] = useState<string | null>(null),
    [size, setSize] = useState(64),
    [light, setLight] = useState(false),
    [error, setError] = useState(""),
    [loaded, setLoaded] = useState(false);
  const query = useQuery({
    queryKey: queryKeys.fontInfo(asset.id),
    queryFn: () => invoke("font_info", { id: asset.id }),
    retry: false,
  });
  useReaderLoad(loaded && !!query.data, !!error || !!query.error);
  const family = `eagle-font-${asset.id}`;
  useEffect(() => {
    if (!active || !onClose) return;
    const escape = (event: KeyboardEvent) => {
      if (
        !event.isComposing &&
        event.key === "Escape" &&
        !isDialogOpen()
      ) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, onClose]);
  useEffect(() => {
    let disposed = false;
    let loadedFace: FontFace | undefined;
    const controller = new AbortController();

    void (async () => {
      const response = await fetch(convertFileSrc(asset.id, "media"), {
        signal: controller.signal,
      });
      if (!response.ok) throw Error("フォントを読み込めません");
      const font = new FontFace(family, await response.arrayBuffer());
      await font.load();
      if (disposed) return;
      document.fonts.add(font);
      loadedFace = font;
      setLoaded(true);
    })().catch((e) => {
      if (!disposed) setError(String(e));
    });
    return () => {
      disposed = true;
      controller.abort();
      if (loadedFace) document.fonts.delete(loadedFace);
    };
  }, [asset.id]);
  useEffect(() => {
    if (active && autoFocus) root.current?.focus();
  }, [active, autoFocus, asset.id]);
  const sample =
    text ??
    (query.data?.glyphs.includes("永")
      ? "永和九年 歳在癸丑\nあいうえお カキクケコ\nAaBbCcDd 0123456789"
      : "The quick brown fox\nAaBbCcDd EeFfGgHh\n0123456789");
  return (
    <section
      ref={root}
      tabIndex={-1}
      className={`font-reader${light ? " font-reader-light" : ""}`}
      aria-label="フォントビューアー"
    >
      <div className="font-summary">
        <span className="font-status" data-ready={loaded} />
        <div>
          <h2>{query.data?.full_name || asset.name}</h2>
          <p>
            {query.data?.family} {query.data?.style}
          </p>
        </div>
        {!isUnregistered(asset.id) && (
          <button
            onClick={() =>
              void invoke("open_asset", { id: asset.id, reveal: false }).catch(
                (e) => setError(String(e)),
              )
            }
          >
            外部アプリで開く
          </button>
        )}
      </div>
      <Tabs
        className="font-tabs"
        label="フォントの表示"
        value={tab}
        onChange={setTab}
        items={[
          { id: "preview", label: "プレビュー" },
          { id: "waterfall", label: "サイズ比較" },
          { id: "glyphs", label: "文字一覧" },
          { id: "info", label: "情報" },
        ]}
      >
        <span />
        <button
          className="font-theme"
          aria-label="背景色を切り替える"
          title="背景色を切り替える"
          onClick={() => setLight(!light)}
        >
          Aa
        </button>
      </Tabs>
      {(error || query.error) && (
        <p role="alert" className="error">
          {error || String(query.error)}
        </p>
      )}
      {!loaded && !error && <p role="status">フォントを読み込んでいます…</p>}
      <div className="font-panel" role="tabpanel">
        {tab === "preview" && (
          <>
            <div className="font-sample-controls">
              <label>
                文字サイズ{" "}
                <input
                  aria-label="フォントの文字サイズ"
                  type="range"
                  min="16"
                  max="144"
                  value={size}
                  onChange={(e) => setSize(Number(e.target.value))}
                />
                <small>{size}px</small>
              </label>
            </div>
            <textarea
              aria-label="フォントの試し打ち"
              spellCheck={false}
              value={sample}
              onChange={(e) => setText(e.target.value)}
              style={{ fontFamily: `"${family}",sans-serif`, fontSize: size }}
            />
            <small>
              未収録の文字は代替フォントで表示される場合があります。
            </small>
          </>
        )}
        {tab === "waterfall" && (
          <>
            <input
              className="font-waterfall-input"
              aria-label="サイズ比較のテキスト"
              placeholder="比較するテキスト"
              value={text ?? ""}
              onChange={(e) => setText(e.target.value)}
            />
            {sizes.map((n) => (
              <div className="font-waterfall-row" key={n}>
                <small>{n}px</small>
                <p
                  style={{ fontFamily: `"${family}",sans-serif`, fontSize: n }}
                >
                  {sample.split("\n")[0]}
                </p>
              </div>
            ))}
          </>
        )}
        {tab === "glyphs" && (
          <>
            <p className="font-glyph-help">
              収録文字（ラテン文字・かな・漢字の一部） · クリックして試し打ち
            </p>
            <div
              className="font-glyph-grid"
              style={{ fontFamily: `"${family}",sans-serif` }}
            >
              {Array.from(query.data?.glyphs ?? "").map((ch) => (
                <button
                  key={ch}
                  title={`U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`}
                  onClick={() => {
                    setText(ch);
                    setTab("preview");
                  }}
                >
                  {ch}
                </button>
              ))}
            </div>
          </>
        )}
        {tab === "info" && (
          <dl className="font-information">
            {[
              ["ファミリー", query.data?.family],
              ["スタイル", query.data?.style],
              ["フルネーム", query.data?.full_name],
              ["グリフ数", query.data?.glyph_count?.toLocaleString()],
              ["Units per em", query.data?.units_per_em],
              ["ファイル", asset.path],
            ].map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value || "—"}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}
