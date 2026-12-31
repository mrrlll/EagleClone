import { closeSearchPanel, searchPanelOpen } from "@codemirror/search";
import { copyText } from "../clipboard";
import { isUnregistered } from "../externalAsset";
import { isDialogOpen, shouldIgnoreKey } from "../keyboard";
import { DocumentHistory } from "./DocumentHistory";
import { notifyError, notifySuccess } from "../app/useNotifications";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useReaderLoad } from "../viewer/readerLoad";
import { useReaderActivity } from "../viewer/readerActivity";
import type { ReaderHandle } from "../viewer/ReaderHandle";
import { EditorView } from "@codemirror/view";
import { Compartment, EditorState } from "@codemirror/state";
import { invoke, NativeError } from "../ipc";
import type { Asset } from "../generated/Asset";
import type { TextFile } from "../generated/TextFile";
import { createDocumentSource } from "./documentSource";
import { confirmDiscardDocumentDraft } from "./documentRecovery";
import { createDocumentRefresh } from "./documentRefresh";
import { documentFormat, editorExtensions, readOnlyDocument } from "./editor";
import { saveStateLabels, useAutosave } from "./useAutosave";
import "./documents.css";

const encodingLabels = {
  utf8: "UTF-8",
  utf8_bom: "UTF-8 (BOM)",
  utf16_le: "UTF-16 LE",
  utf16_be: "UTF-16 BE",
  shift_jis: "Shift_JIS",
} as const;

/**
 * txt / md / json in the main area. Edits are written back to the original
 * file about a second after typing stops.
 */
export default function DocumentReader({
  asset,
  expectedIdentity,
  onClose,
  onOpenAsset,
  ref,
}: {
  asset: Asset;
  expectedIdentity?: string | null;
  onClose?: () => void;
  /** A linked library file (Ctrl+click on a link or a [[note]]). */
  onOpenAsset: (id: string) => void;
  ref?: React.Ref<ReaderHandle>;
}) {
  const { active, latest: activity } = useReaderActivity();
  const root = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [historyLock] = useState(() => new Compartment());
  const restoring = useRef(false);
  const discarding = useRef(false);
  const [source] = useState(() => createDocumentSource(asset.id, expectedIdentity));
  const [sourceError, setSourceError] = useState("");
  const generation = useRef(0);
  const text = useRef("");
  const sourceReadOnly = useRef(true);
  const revision = useRef<string | null>(null);
  const [info, setInfo] = useState<{
    encoding: keyof typeof encodingLabels;
    crlf: boolean;
    readOnly: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  useReaderLoad(!!info, !!(error || sourceError) && !info);
  const format = documentFormat(asset.path);

  const recordReplacement = useCallback((error: unknown) => {
    if (!(error instanceof NativeError) || error.code !== "source_replaced") return false;
    if (!source.replaced()) {
      source.rejectReplacement(error);
      view.current?.dispatch({ effects: historyLock.reconfigure(readOnlyDocument) });
      setSourceError(error.message);
    }
    return true;
  }, [historyLock, source]);
  const save = useCallback(
    async (force: boolean) => {
      if (isUnregistered(asset.id) || sourceReadOnly.current) return;
      generation.current++;
      try {
        revision.current = await source.write(text.current, force ? null : revision.current);
      } catch (error) {
        recordReplacement(error);
        throw error;
      }
    },
    [asset.id, recordReplacement, source],
  );
  const autosave = useAutosave(save);
  useImperativeHandle(ref, () => ({
    flush: () => !restoring.current && autosave.flush(),
    escape: () => {
      const editor = view.current;
      return !!editor && searchPanelOpen(editor.state) && closeSearchPanel(editor);
    },
  }), [autosave.flush]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const openAssetRef = useRef(onOpenAsset);
  openAssetRef.current = onOpenAsset;
  const close = useCallback(() => {
    void autosave.flush().then((ok) => {
      if (ok) closeRef.current?.();
    });
  }, [autosave]);

  function installFile(file: TextFile, focus: boolean) {
    if (!host.current) return;
    source.pin(file);
    generation.current++;
    setError("");
    text.current = file.text;
    const readOnly = isUnregistered(asset.id) || file.read_only;
    sourceReadOnly.current = readOnly;
    revision.current = file.revision;
    setInfo({
      encoding: file.encoding,
      crlf: file.crlf,
      readOnly,
    });
    view.current?.destroy();
    view.current = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: file.text,
        extensions: [
          historyLock.of([]),
          editorExtensions({
            format,
            readOnly,
            onChange: (value) => {
              if (source.replaced()) return;
              generation.current++;
              text.current = value;
              autosave.changed();
            },
            links: {
              openLink: (href) =>
                void invoke("open_link", { url: href }).catch((e) =>
                  setError(String(e instanceof Error ? e.message : e)),
                ),
              // Save first, so coming back finds the edits on disk.
              openAsset: (id) =>
                void autosave.flush().then((ok) => {
                  if (ok && activity.current.active) openAssetRef.current(id);
                }),
              resolve: (refs) =>
                invoke("resolve_document_refs", { id: asset.id, refs }),
            },
          }),
        ],
      }),
    });
    if (focus && activity.current.active) view.current.focus();
  }
  const installFromEffect = useEffectEvent(installFile);

  useEffect(() => {
    let disposed = false;
    setError("");
    void source.read()
      .then((file) => {
        if (!disposed) installFromEffect(file, activity.current.autoFocus);
      })
      .catch((error) => {
        if (!disposed && !recordReplacement(error)) setError(String(error));
      });
    return () => {
      disposed = true;
      view.current?.destroy();
      view.current = null;
    };
  }, [activity, recordReplacement, source]);

  useEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        closeRef.current &&
        event.key === "Escape" &&
        !shouldIgnoreKey(event, "isComposing", "defaultPrevented") &&
        !isDialogOpen()
      ) {
        event.preventDefault();
        close();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        if (
          !closeRef.current &&
          !root.current?.contains(document.activeElement)
        )
          return;
        event.preventDefault();
        void autosave.flush();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, close, autosave]);

  // Recheck both on tab activation and on returning to the application.
  useLayoutEffect(() => {
    if (!active) return;
    const refresh = createDocumentRefresh({
      current: () => {
        const editor = view.current;
        if (
          !activity.current.active ||
          !editor ||
          editor.compositionStarted ||
          source.replaced() ||
          restoring.current ||
          !autosave.isClean() ||
          !revision.current
        ) {
          return null;
        }
        return { revision: revision.current, generation: generation.current };
      },
      read: source.read,
      replace: (file) => installFromEffect(file, !!view.current?.hasFocus),
      onError: (error) => {
        if (!recordReplacement(error))
          notifyError(String(error), "文書の変更を確認できませんでした");
      },
    });
    const check = () => void refresh.check();
    check();
    window.addEventListener("focus", check);
    return () => {
      refresh.cancel();
      window.removeEventListener("focus", check);
    };
  }, [active, activity, autosave.isClean, recordReplacement, source]);

  async function reload(version?: string) {
    if (restoring.current || source.replaced()) return false;
    const editor = view.current;
    if (!editor) return false;
    restoring.current = true;
    generation.current++;
    editor.dispatch({
      effects: historyLock.reconfigure(readOnlyDocument),
    });
    try {
      if (version !== undefined) {
        if (!(await autosave.flush()) || !revision.current) return false;
        await source.restore(version, revision.current);
      }
      const file = await source.read();
      if (view.current !== editor) return false;
      installFile(file, editor.hasFocus || activity.current.autoFocus);
      autosave.reset();
      if (version !== undefined) notifySuccess("文書を選択した版に戻しました");
      return true;
    } catch (error) {
      if (!recordReplacement(error)) setError(String(error));
      return false;
    } finally {
      restoring.current = false;
      if (view.current === editor && !source.replaced())
        editor.dispatch({ effects: historyLock.reconfigure([]) });
    }
  }
  function formatJson() {
    const current = view.current;
    if (!current || current.state.readOnly || source.replaced()) return;
    try {
      const pretty =
        JSON.stringify(JSON.parse(current.state.doc.toString()), null, 2) +
        "\n";
      current.dispatch({
        changes: { from: 0, to: current.state.doc.length, insert: pretty },
      });
    } catch (e) {
      setError(`JSON を整形できません: ${e instanceof Error ? e.message : e}`);
    }
  }

  async function discardDraft() {
    const editor = view.current;
    const pending = () =>
      !!editor && view.current === editor && source.replaced() && !autosave.isClean();
    if (discarding.current || !pending()) return;
    discarding.current = true;
    try {
      await confirmDiscardDocumentDraft(asset.name, pending, autosave.reset);
    } catch (error) {
      notifyError(String(error), "下書きの破棄を確認できませんでした");
    } finally {
      discarding.current = false;
    }
  }
  const hasReplacedDraft = !!sourceError && !autosave.isClean();

  return (
    <section
      ref={root}
      className={`document-reader document-${format}`}
      aria-label="ドキュメント"
    >
      <div className="document-bar">
        <span className="document-format">
          {format === "markdown"
            ? "Markdown"
            : format === "json"
              ? "JSON"
              : "テキスト"}
        </span>
        {info && (
          <small>
            {encodingLabels[info.encoding]} · {info.crlf ? "CRLF" : "LF"}
          </small>
        )}
        <span className="toolbar-spacer" />
        {info && !info.readOnly && !sourceError && (
          <DocumentHistory
            id={asset.id}
            revision={revision.current}
            onRestore={reload}
          />
        )}
        {format === "json" && info && !info.readOnly && !sourceError && (
          <button onClick={formatJson}>整形</button>
        )}
        {!isUnregistered(asset.id) && (
          <button
            onClick={() =>
              void invoke("open_asset", { id: asset.id, reveal: false }).catch(
                (e) => setError(String(e instanceof Error ? e.message : e)),
              )
            }
          >
            外部アプリで開く
          </button>
        )}
        <span
          className="document-save-state"
          data-state={sourceError || info?.readOnly ? "read-only" : autosave.state}
          role="status"
        >
          {sourceError || info?.readOnly ? "読み取り専用" : saveStateLabels[autosave.state]}
        </span>
      </div>
      {info?.readOnly && !isUnregistered(asset.id) && (
        <p className="document-notice">
          文字コードを判定できなかったため、内容を壊さないよう読み取り専用で開いています。
        </p>
      )}
      {sourceError && (
        <div className="document-notice document-conflict">
          <span role="alert">
            {sourceError} このタブの内容は読み取り専用です。
            {hasReplacedDraft && " 閉じる前に、必要な下書きをコピーしてください。"}
          </span>
          {info && (
            <button onClick={() => {
              const editor = view.current;
              if (editor) void copyText(editor.state.doc.toString()).catch((error) =>
                notifyError(String(error), "本文をコピーできませんでした"),
              );
            }}>
              本文をコピー
            </button>
          )}
          {hasReplacedDraft && (
            <button disabled={autosave.state === "saving"} onClick={() => void discardDraft()}>
              下書きを破棄
            </button>
          )}
        </div>
      )}
      {!sourceError && autosave.state === "conflict" && (
        <div className="document-notice document-conflict" role="alert">
          <span>
            このファイルはほかのアプリで変更されています。編集内容はまだ保存されていません。
          </span>
          <button onClick={() => void reload()}>ファイルの内容を読み込む</button>
          <button className="primary" onClick={() => void autosave.overwrite()}>
            この内容で上書き
          </button>
        </div>
      )}
      {!sourceError && (error || autosave.error) && (
        <p role="alert" className="error">
          {error || autosave.error}
        </p>
      )}
      <div className="document-scroll">
        <div ref={host} className="document-editor" />
      </div>
    </section>
  );
}
