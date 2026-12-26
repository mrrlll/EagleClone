/// <reference types="vite/client" />

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AppDialog, FieldError, useSubmit } from "../../dialogs/AppDialog";
import { notifyError } from "../../app/useNotifications";
import type { PdfReadingDictionary } from "../../generated/PdfReadingDictionary";
import type { PdfReadingEntry } from "../../generated/PdfReadingEntry";
import { graphemes, han, readingRegion } from "./pdfReadingLayout";
import {
  localReadingSpans,
  readingPosition,
  withFurigana,
  type IndexedReading,
} from "./pdfReadingResolver";
import type { PdfReadings, ReadingTarget } from "./usePdfReadings";

const notices = import.meta.glob<string>(
  "../../../crates/catalog/pdf-readings/{COPYING,NOTICE,*LICENSE*}",
  {
    eager: true,
    query: "?raw",
    import: "default",
  },
);

export type ReadingEdit = {
  target?: ReadingTarget;
  reading?: string;
  surface?: string;
  entry?: PdfReadingEntry;
  adjust?: boolean;
};

export function PdfReadingBubble({
  readings,
  onEdit,
}: {
  readings: PdfReadings;
  onEdit?: (edit: ReadingEdit) => void;
}) {
  const { anchor, resolution } = readings;
  if (!anchor || !resolution) return null;
  const { target, pending, unavailable } = resolution;
  const match = resolution.readings.find(
    ({ start, end }) => start === target.start && end === target.end,
  );
  const surface = target.row.text.slice(target.start, target.end);
  if (!han.test(surface) && !match) return null;
  const edit = (adjust?: boolean) =>
    onEdit?.({
      target,
      adjust,
      reading: match?.reading,
      entry: readings.dictionary.data?.entries.find(
        ({ id }) => id === match?.entryId,
      ),
    });
  const above = anchor.top > window.innerHeight / 2;
  return (
    <div
      ref={readings.bubble}
      className="pdf-reading-bubble"
      aria-label="PDFの読み"
      style={{
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - 310)),
        ...(above
          ? { bottom: window.innerHeight - anchor.top + 5 }
          : { top: anchor.bottom + 5 }),
      }}
    >
      <div className="pdf-reading-result" aria-live="polite">
        <strong>{surface}</strong>
        {match?.reading && (
          <span>
            {match.reading} <small>［{match.source}］</small>
          </span>
        )}
        {!match?.reading &&
          (match?.candidates?.length ? (
            <small>
              {match.candidates.length > 1
                ? "読みが複数あります"
                : "読みの候補"}
            </small>
          ) : (
            <small>
              {pending
                ? "辞書を準備中…"
                : unavailable
                  ? "推定辞書を利用できません"
                  : "読み不明"}
            </small>
          ))}
      </div>
      {match?.original && <small>原文のルビ {match.original}</small>}
      {!!match?.candidates?.length && (
        <ul>
          {match.candidates.slice(0, 8).map(({ reading, source }, index) => (
            <li key={`${reading}:${source}:${index}`}>
              {reading} <small>［{source}］</small>
            </li>
          ))}
        </ul>
      )}
      {match?.source?.endsWith("ページのルビ") &&
        readings.scannedCount < (readings.totalPages ?? 0) && (
          <small>未調査のページがあります</small>
        )}
      {onEdit && <div className="pdf-reading-actions">
        <button
          type="button"
          disabled={!readings.dictionary.isSuccess}
          onClick={() => edit()}
        >
          修正／登録
        </button>
        <button
          type="button"
          disabled={!readings.dictionary.isSuccess}
          onClick={() => edit(true)}
        >
          範囲を調整
        </button>
      </div>}
    </div>
  );
}

export function PdfReadingEditor({
  edit,
  readings,
  encrypted,
  onClose,
}: {
  edit: ReadingEdit;
  readings: PdfReadings;
  encrypted: boolean;
  onClose: () => void;
}) {
  const { entry, target } = edit;
  const [snapshot, setSnapshot] = useState<PdfReadingDictionary>();
  const [verificationError, setVerificationError] = useState("");
  const { readSnapshot } = readings;
  useEffect(() => {
    let live = true;
    void readSnapshot(true).then(
      (verified) => {
        if (live) setSnapshot(verified);
      },
      (error) => {
        if (live) setVerificationError(String(error));
      },
    );
    return () => {
      live = false;
    };
  }, [readSnapshot]);
  const [reading, setReading] = useState(entry?.reading ?? edit.reading ?? "");
  const [surface, setSurface] = useState(entry?.surface ?? edit.surface ?? "");
  const [start, setStart] = useState(target?.start ?? 0);
  const [end, setEnd] = useState(target?.end ?? 0);
  const [local, setLocal] = useState(!!target || !!entry?.position);
  const [adjust, setAdjust] = useState(!!edit.adjust);
  const [confirm, setConfirm] = useState(false);
  const { busy, error, run } = useSubmit();
  const composing = useRef(false);
  const text = target?.row.text ?? "";
  const selected = target ? text.slice(start, end).trim() : surface.trim();
  const bounds = target
    ? [
        ...Array.from(graphemes.segment(text), ({ index }) => index),
        text.length,
      ]
    : [];
  const region = target && readingRegion(target.row, target.start, target.end);
  const startIndex = bounds.indexOf(start);
  const endIndex = bounds.indexOf(end);
  const dirty =
    reading !== (entry?.reading ?? edit.reading ?? "") ||
    surface !== (entry?.surface ?? edit.surface ?? "") ||
    start !== (target?.start ?? 0) ||
    end !== (target?.end ?? 0) ||
    local !== (!!target || !!entry?.position);
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Enter") {
      event.stopPropagation();
      if (
        composing.current ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229
      )
        event.preventDefault();
      else if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    }
  };
  const save = async () => {
    if (!snapshot?.version) throw new Error("辞書を確認できません。");
    const surface = selected.normalize("NFC");
    let position = local ? (entry?.position ?? null) : null;
    if (target && !readingRegion(target.row, start, end))
      throw new Error("段やセルをまたがない範囲を選んでください。");
    if (local && target) {
      const other = await localReadingSpans(
        target.row.text,
        target.page,
        target.offset,
        snapshot.entries.filter(({ id }) => id !== entry?.id),
      );
      if (other.some((item) => item.start < end && start < item.end))
        throw new Error(
          "別の個別修正と範囲が重なっています。既存の修正を開いて編集してください。",
        );
      const lead =
        text.slice(start, end).length -
        text.slice(start, end).trimStart().length;
      position = await readingPosition(
        target.page,
        target.offset,
        text,
        start + lead,
        start + lead + selected.length,
      );
    }
    const value: PdfReadingEntry = {
      id: entry?.id ?? crypto.randomUUID(),
      position,
      surface,
      reading: reading.trim().normalize("NFC"),
      preferred: !local && !!entry?.preferred,
    };
    const prior = snapshot.entries.filter((item) => item.id !== value.id);
    const duplicate = prior.find(
      (item) =>
        item.surface === value.surface &&
        item.reading === value.reading &&
        JSON.stringify(item.position) === JSON.stringify(value.position),
    );
    const remaining = prior.filter(
      (item) =>
        item.id !== duplicate?.id &&
        (!value.position ||
          item.position?.page !== value.position.page ||
          item.position?.start !== value.position.start ||
          item.position?.context !== value.position.context),
    );
    await readings.save(
      [
        ...remaining,
        duplicate?.preferred ? { ...value, preferred: true } : value,
      ],
      snapshot,
    );
    onClose();
  };
  return (
    <AppDialog
      className="operation-dialog pdf-reading-editor"
      busy={busy}
      onClose={onClose}
      onKeyDown={key}
      onEscapeKeyDown={(event) => {
        event.stopPropagation();
        if (composing.current || event.isComposing || event.keyCode === 229)
          event.preventDefault();
      }}
      onPointerDownOutside={(event) => {
        if (dirty) {
          event.preventDefault();
          setConfirm(true);
        }
      }}
    >
      <Dialog.Title>PDFの読みを編集</Dialog.Title>
      <Dialog.Description>
        {encrypted
          ? "登録した表記と読みはライブラリに保存されます。"
          : "表記に対応する読みと適用範囲を指定します。"}
      </Dialog.Description>
      {confirm ? (
        <div>
          <p role="alert">入力した変更を破棄しますか？</p>
          <div className="context-dialog-actions">
            <button type="button" onClick={() => setConfirm(false)}>
              編集を続ける
            </button>
            <button type="button" onClick={onClose}>
              破棄する
            </button>
          </div>
        </div>
      ) : (
        <form
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onSubmit={(event) => {
            event.preventDefault();
            if (
              snapshot &&
              !busy &&
              !composing.current &&
              selected &&
              reading.trim()
            )
              void run(save);
          }}
        >
          {target ? (
            <div className="pdf-reading-range">
              <span>
                表記 <strong>{selected}</strong>
              </span>
              <button
                type="button"
                onClick={() => setAdjust(!adjust)}
                aria-expanded={adjust}
              >
                範囲を調整
              </button>
              {adjust && (
                <div>
                  <p className="pdf-reading-excerpt">
                    {text.slice(Math.max(0, start - 25), start)}
                    <mark>{text.slice(start, end)}</mark>
                    {text.slice(end, end + 25)}
                  </p>
                  <div className="pdf-reading-actions">
                    <button
                      type="button"
                      disabled={
                        startIndex <= 0 || !region || start <= region.start
                      }
                      onClick={() => setStart(bounds[startIndex - 1])}
                    >
                      左を広げる
                    </button>
                    <button
                      type="button"
                      disabled={startIndex < 0 || startIndex + 1 >= endIndex}
                      onClick={() => setStart(bounds[startIndex + 1])}
                    >
                      左を縮める
                    </button>
                    <button
                      type="button"
                      disabled={endIndex <= startIndex + 1}
                      onClick={() => setEnd(bounds[endIndex - 1])}
                    >
                      右を縮める
                    </button>
                    <button
                      type="button"
                      disabled={
                        endIndex < 0 ||
                        endIndex >= bounds.length - 1 ||
                        !region ||
                        end >= region.end
                      }
                      onClick={() => setEnd(bounds[endIndex + 1])}
                    >
                      右を広げる
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <label>
              表記
              <input
                aria-label="表記"
                required
                maxLength={128}
                value={surface}
                readOnly={!!entry?.position}
                onChange={(event) => setSurface(event.target.value)}
              />
            </label>
          )}
          <label>
            読み
            <input
              aria-label="読み"
              autoFocus
              required
              maxLength={128}
              value={reading}
              onChange={(event) => setReading(event.target.value)}
            />
          </label>
          {(target || entry?.position) && (
            <fieldset disabled={busy || !target}>
              <legend>適用範囲</legend>
              <label>
                <input
                  type="radio"
                  checked={local}
                  onChange={() => setLocal(true)}
                />
                ここだけ
              </label>
              <label>
                <input
                  type="radio"
                  checked={!local}
                  onChange={() => setLocal(false)}
                />
                このPDFの辞書に登録
              </label>
            </fieldset>
          )}
          <p>
            コピーの例{" "}
            <output>
              {reading.trim()
                ? withFurigana(selected, reading.trim())
                : selected}
            </output>
          </p>
          <FieldError message={verificationError || error} />
          {!!error &&
            readings.dictionary.data &&
            readings.dictionary.data.revision !== snapshot?.revision && (
              <button
                type="button"
                onClick={() =>
                  void readSnapshot(true).then(setSnapshot, (error) =>
                    setVerificationError(String(error)),
                  )
                }
              >
                最新の辞書で編集を続ける
              </button>
            )}
          <div className="context-dialog-actions">
            <button type="button" onClick={onClose} disabled={busy}>
              キャンセル
            </button>
            <button
              type="submit"
              disabled={
                busy ||
                !snapshot ||
                (!!target && !readingRegion(target.row, start, end)) ||
                !selected ||
                !reading.trim() ||
                selected.length > 128
              }
            >
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      )}
    </AppDialog>
  );
}

export function PdfReadingPanel({
  readings,
  onEdit,
  onPage,
}: {
  readings: PdfReadings;
  onEdit: (edit: ReadingEdit) => void;
  onPage: (page: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all");
  const [deleting, setDeleting] = useState<PdfReadingEntry>();
  const dictionary = readings.dictionary.isSuccess
    ? readings.dictionary.data
    : undefined;
  const search = ({
    surface,
    reading,
  }: Pick<IndexedReading, "surface" | "reading">) =>
    surface.includes(query.trim().normalize("NFC")) ||
    reading.includes(query.trim().normalize("NFC"));
  const mutate = (entries: PdfReadingEntry[]) =>
    readings.save(entries).catch((error) => notifyError(String(error)));
  const entries =
    dictionary?.entries.filter(
      (entry) =>
        search(entry) &&
        (scope === "all" || Boolean(entry.position) === (scope === "local")),
    ) ?? [];
  return (
    <div className="pdf-dictionary">
      <div className="pdf-reading-actions">
        <button type="button" disabled={!dictionary} onClick={() => onEdit({})}>
          読みを追加
        </button>
        <button
          type="button"
          disabled={
            !readings.allowed || readings.scannedCount >= readings.totalPages
          }
          onClick={readings.scan ? readings.stopScan : readings.startScan}
        >
          {readings.scan ? "調査を停止" : "全ページのルビを調べる"}
        </button>
      </div>
      {!readings.allowed ? (
        <p>読みを利用できないPDFです。</p>
      ) : (
        <p role="status">
          {readings.scannedCount} / {readings.totalPages} ページ調査済み
          {readings.scan ? "・調査中" : ""}
        </p>
      )}
      <p>別の箇所の候補に使うのは、構造タグのある原文ルビです。</p>
      {readings.incompleteIndex ? (
        <p>
          収集上限に達しました。全候補を確認できるまで自動の読みを控えます。
        </p>
      ) : (
        readings.scannedCount === readings.totalPages &&
        dictionary &&
        !readings.index.length && (
          <p>候補に使えるタグ付きのルビはありませんでした。</p>
        )
      )}
      {readings.dictionary.isError && (
        <p role="alert">辞書を確認できません。</p>
      )}
      <input
        type="search"
        aria-label="辞書を検索"
        placeholder="表記・読みを検索"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <select
        aria-label="辞書の適用範囲"
        value={scope}
        onChange={(event) => setScope(event.target.value)}
      >
        <option value="all">すべて</option>
        <option value="global">PDF全体</option>
        <option value="local">この箇所</option>
      </select>
      {!entries.length && dictionary && <p>一致する登録がありません。</p>}
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            <strong>{entry.surface}</strong> {entry.reading}
            {entry.preferred ? " ［既定］" : ""}
            <div className="pdf-reading-actions">
              {entry.position && (
                <button
                  type="button"
                  onClick={() => onPage(entry.position!.page)}
                >
                  {entry.position.page}ページ
                </button>
              )}
              <button type="button" onClick={() => onEdit({ entry })}>
                編集
              </button>
              {!entry.position && !entry.preferred && (
                <button
                  type="button"
                  onClick={() => {
                    void mutate(
                      dictionary!.entries.map((item) =>
                        item.surface === entry.surface && !item.position
                          ? { ...item, preferred: item.id === entry.id }
                          : item,
                      ),
                    );
                  }}
                >
                  既定にする
                </button>
              )}
              <button type="button" onClick={() => setDeleting(entry)}>
                削除
              </button>
            </div>
          </li>
        ))}
      </ul>
      {!!dictionary?.archived.length && (
        <details>
          <summary>以前の版の登録</summary>
          <ul>
            {dictionary.archived.filter(search).map((entry, index) => (
              <li key={`${entry.id}:${index}`}>
                {entry.surface} {entry.reading}{" "}
                <button
                  type="button"
                  onClick={() =>
                    onEdit({ surface: entry.surface, reading: entry.reading })
                  }
                >
                  引き継ぐ
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {!!readings.index.length && (
        <details>
          <summary>原文から集めた読み</summary>
          <ul>
            {readings.index
              .filter(search)
              .slice(0, 100)
              .map((entry, index) => (
                <li key={`${entry.page}:${entry.surface}:${index}`}>
                  {entry.surface} {entry.reading}
                  <button type="button" onClick={() => onPage(entry.page)}>
                    {entry.page}ページ
                  </button>
                  <button
                    type="button"
                    disabled={!dictionary}
                    onClick={() =>
                      onEdit({ surface: entry.surface, reading: entry.reading })
                    }
                  >
                    登録
                  </button>
                </li>
              ))}
          </ul>
        </details>
      )}
      <details className="pdf-dictionary-notices">
        <summary>同梱辞書と解析器のライセンス</summary>
        {Object.entries(notices).map(([path, notice]) => (
          <details key={path}>
            <summary>{path.split("/").at(-1)}</summary>
            <pre>{notice}</pre>
          </details>
        ))}
      </details>
      {deleting && (
        <AppDialog
          className="operation-dialog"
          onClose={() => setDeleting(undefined)}
        >
          <Dialog.Title>読みの登録を削除</Dialog.Title>
          <Dialog.Description>
            「{deleting.surface}」の読み「{deleting.reading}」を削除しますか？
          </Dialog.Description>
          <div className="context-dialog-actions">
            <button type="button" onClick={() => setDeleting(undefined)}>
              キャンセル
            </button>
            <button
              type="button"
              onClick={() => {
                void mutate(
                  dictionary?.entries.filter(
                    (entry) => entry.id !== deleting.id,
                  ) ?? [],
                );
                setDeleting(undefined);
              }}
            >
              削除
            </button>
          </div>
        </AppDialog>
      )}
    </div>
  );
}
