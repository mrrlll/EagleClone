import { queryKeys } from "../queryKeys";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatDateTime, formatFileSize } from "../format";
import { invoke } from "../ipc";
import { notifyError } from "../app/useNotifications";

export function DocumentHistory({
  id,
  revision,
  onRestore,
}: {
  id: string;
  revision: string | null;
  onRestore: (version: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const history = useQuery({
    queryKey: queryKeys.documentBackups(id, revision),
    queryFn: () => invoke("list_document_backups", { id }),
    enabled: open,
  });

  async function restore() {
    if (!selected) return;
    setRestoring(true);
    try {
      if (await onRestore(selected)) {
        setSelected(null);
        setOpen(false);
      }
    } catch (error) {
      notifyError(String(error), "文書を前の版に戻せませんでした");
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="document-history">
      <button
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setSelected(null);
        }}
      >
        前の版に戻す
      </button>
      {open && (
        <section className="document-history-panel" aria-label="文書の控え">
          {history.isPending ? (
            <p role="status">読み込み中…</p>
          ) : history.isError ? (
            <p role="alert">{String(history.error)}</p>
          ) : !history.data.length ? (
            <p>文書の控えはありません</p>
          ) : (
            <ul>
              {history.data.map((backup) => (
                <li key={backup.version}>
                  <button
                    disabled={restoring}
                    aria-pressed={selected === backup.version}
                    onClick={() => setSelected(backup.version)}
                  >
                    <time dateTime={new Date(backup.created_ms).toISOString()}>
                      {formatDateTime(backup.created_ms, "full")}
                    </time>
                    <small>
                      {formatFileSize(backup.bytes)}
                      {backup.daily ? " · その日の最初の保存前" : ""}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {selected && (
            <button
              className="primary"
              disabled={restoring}
              onClick={() => void restore()}
            >
              {restoring ? "復元中…" : "選択した版に戻す"}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
