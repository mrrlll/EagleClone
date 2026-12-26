import { closeSearchPanel, searchPanelOpen } from "@codemirror/search";
import { isUnregistered } from "../externalAsset";
import { isDialogOpen, shouldIgnoreKey } from "../keyboard";
import { DocumentHistory } from "./DocumentHistory";
import { notifyError, notifySuccess } from "../app/useNotifications";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { ReaderHandle } from "../viewer/ReaderHandle";
import { EditorView } from "@codemirror/view";
import { Compartment, EditorState } from "@codemirror/state";
import { invoke } from "../ipc";
import type { Asset } from "../generated/Asset";
import { documentFormat, editorExtensions } from "./editor";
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
  onClose,
  onOpenAsset,
  ref,
}: {
  asset: Asset;
  onClose?: () => void;
  /** A linked library file (Ctrl+click on a link or a [[note]]). */
  onOpenAsset: (id: string) => void;
  ref?: React.Ref<ReaderHandle>;
}) {
  const root = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [historyLock] = useState(() => new Compartment());
  const restoring = useRef(false);
  const text = useRef("");
  const sourceReadOnly = useRef(true);
  const revision = useRef<string | null>(null);
  const [info, setInfo] = useState<{
    encoding: keyof typeof encodingLabels;
    crlf: boolean;
    readOnly: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const [loadKey, setLoadKey] = useState(0);
  const format = documentFormat(asset.path);

  const save = useCallback(
    async (force: boolean) => {
      if (isUnregistered(asset.id) || sourceReadOnly.current) return;
      revision.current = await invoke("write_text_file", {
        id: asset.id,
        text: text.current,
        revision: force ? null : revision.current,
      });
    },
    [asset.id],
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

  useEffect(() => {
    let disposed = false;
    setError("");
    void invoke("read_text_file", { id: asset.id })
      .then((file) => {
        if (disposed || !host.current) return;
        text.current = file.text;
        sourceReadOnly.current = file.read_only;
        revision.current = file.revision;
        setInfo({
          encoding: file.encoding,
          crlf: file.crlf,
          readOnly: file.read_only,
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
                readOnly: file.read_only,
                onChange: (value) => {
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
                      if (ok) openAssetRef.current(id);
                    }),
                  resolve: (refs) =>
                    invoke("resolve_document_refs", { id: asset.id, refs }),
                },
              }),
            ],
          }),
        });
        view.current.focus();
      })
      .catch((e) => {
        if (!disposed) setError(String(e instanceof Error ? e.message : e));
      });
    return () => {
      disposed = true;
      view.current?.destroy();
      view.current = null;
    };
    // The autosave callbacks are stable; reloading is driven by loadKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, loadKey]);

  useEffect(() => {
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
  }, [close, autosave]);

  // Coming back to the app: pick up changes made elsewhere, unless there are
  // unsaved edits here (those end in a conflict notice when saved).
  const saveState = autosave.state;
  useEffect(() => {
    const focus = () => {
      if (saveState !== "saved") return;
      void invoke("read_text_file", { id: asset.id })
        .then((file) => {
          if (revision.current && file.revision !== revision.current)
            setLoadKey((k) => k + 1);
        })
        .catch((e) =>
          notifyError(String(e), "文書の変更を確認できませんでした"),
        );
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [asset.id, saveState]);

  function reload() {
    autosave.reset();
    setLoadKey((k) => k + 1);
  }
  function formatJson() {
    if (restoring.current) return;
    const current = view.current;
    if (!current) return;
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
        {info && !info.readOnly && (
          <DocumentHistory
            id={asset.id}
            revision={revision.current}
            onRestore={async (version) => {
              if (restoring.current) return false;
              restoring.current = true;
              const editor = view.current;
              editor?.dispatch({
                effects: historyLock.reconfigure([
                  EditorState.readOnly.of(true),
                  EditorView.editable.of(false),
                ]),
              });
              try {
                if (!(await autosave.flush()) || !revision.current)
                  return false;
                revision.current = await invoke("restore_document_backup", {
                  id: asset.id,
                  version,
                  revision: revision.current,
                });
                reload();
                notifySuccess("文書を選択した版に戻しました");
                return true;
              } finally {
                restoring.current = false;
                if (editor && view.current === editor)
                  editor.dispatch({ effects: historyLock.reconfigure([]) });
              }
            }}
          />
        )}
        {format === "json" && !info?.readOnly && (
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
          data-state={info?.readOnly ? "read-only" : autosave.state}
          role="status"
        >
          {info?.readOnly ? "読み取り専用" : saveStateLabels[autosave.state]}
        </span>
      </div>
      {info?.readOnly && !isUnregistered(asset.id) && (
        <p className="document-notice">
          文字コードを判定できなかったため、内容を壊さないよう読み取り専用で開いています。
        </p>
      )}
      {autosave.state === "conflict" && (
        <div className="document-notice document-conflict" role="alert">
          <span>
            このファイルはほかのアプリで変更されています。編集内容はまだ保存されていません。
          </span>
          <button onClick={reload}>ファイルの内容を読み込む</button>
          <button className="primary" onClick={() => void autosave.overwrite()}>
            この内容で上書き
          </button>
        </div>
      )}
      {(error || autosave.error) && (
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
