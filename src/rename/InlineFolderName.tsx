import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export function InlineFolderName({
  name,
  art,
  diskFolder,
  onSave,
  onClose,
}: {
  name: string;
  art: ReactNode;
  diskFolder?: string;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  useEffect(() => {
    const input = field.current;
    if (!input) return;
    const section = input.closest("details");
    if (section) section.open = true;
    input.scrollIntoView({ block: "nearest" });
    input.focus();
    input.select();
  }, []);

  function finish(
    input: HTMLInputElement | null,
    pane: Element | null | undefined,
    restoreFocus: boolean,
  ) {
    const restore =
      restoreFocus &&
      (document.activeElement === input || document.activeElement === document.body);
    onClose();
    if (restore)
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const target = pane?.querySelector<HTMLElement>(
          'button.subfolder-card[aria-pressed="true"]',
        ) ?? pane?.querySelector<HTMLElement>(".canvas");
        target?.focus({ preventScroll: true });
      });
  }

  async function commit(restoreFocus: boolean) {
    if (submitting.current) return;
    const input = field.current;
    const pane = input?.closest("[data-explorer-pane]");
    submitting.current = true;
    setBusy(true);
    try {
      if (!draft.trim()) throw Error("フォルダ名を入力してください");
      if (draft !== name) await onSave(draft);
      finish(input, pane, restoreFocus);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      submitting.current = false;
      setBusy(false);
      if (!restoreFocus)
        requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    }
  }

  return (
    <div
      className="subfolder-card selected subfolder-card--editing"
      data-disk-folder={diskFolder}
    >
      {art}
      <input
        ref={field}
        aria-label="フォルダ名"
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        value={draft}
        readOnly={busy}
        spellCheck={false}
        onChange={(event) => {
          setDraft(event.target.value);
          setError("");
        }}
        onBlur={() => void commit(false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Enter") void commit(true);
            else if (!submitting.current) {
              submitting.current = true;
              finish(field.current, field.current?.closest("[data-explorer-pane]"), true);
            }
          }
        }}
      />
      {error && <span id={errorId} role="alert">{error}</span>}
    </div>
  );
}
