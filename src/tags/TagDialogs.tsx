import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AppDialog, FieldError, useSubmit } from "../dialogs/AppDialog";

/** Merges several tags into one of them. */
export function MergeDialog({
  names,
  onClose,
  onMerge,
}: {
  names: string[];
  onClose: () => void;
  onMerge: (target: string) => Promise<void>;
}) {
  const [target, setTarget] = useState(names[0]);
  const { busy, error, run } = useSubmit();
  return (
    <AppDialog
      onClose={onClose}
      busy={busy}
      className="operation-dialog tag-merge-dialog"
    >
      <Dialog.Title>{names.length} 個のタグを統合</Dialog.Title>
      <Dialog.Description>
        残すタグを選んでください。ほかのタグが付いたファイルはこのタグになり、ほかのタグはなくなります。
      </Dialog.Description>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await onMerge(target);
            onClose();
          });
        }}
      >
        <div
          className="tag-merge-options"
          role="radiogroup"
          aria-label="残すタグ"
        >
          {names.map((name) => (
            <label key={name}>
              <input
                type="radio"
                name="merge-target"
                checked={target === name}
                onChange={() => setTarget(name)}
              />
              {name}
            </label>
          ))}
        </div>
        <FieldError message={error} />
        <div className="dialog-actions">
          <button type="submit" disabled={busy}>
            {busy ? "処理中…" : "統合する"}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
        </div>
      </form>
    </AppDialog>
  );
}

/** Renames a tag; naming it after an existing tag merges the two. */
export function RenameDialog({
  from,
  existing,
  onClose,
  onRename,
}: {
  from: string;
  existing: Set<string>;
  onClose: () => void;
  onRename: (to: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(from);
  const { busy, error, run } = useSubmit();
  const to = draft.trim();
  const merge = to !== from && existing.has(to);
  const problem = !to
    ? "タグ名を入力してください"
    : to.includes(",")
      ? "タグ名にカンマは使えません"
      : "";
  return (
    <AppDialog
      onClose={onClose}
      busy={busy}
      className="operation-dialog tag-rename-dialog"
    >
      <Dialog.Title>タグ名の変更</Dialog.Title>
      <Dialog.Description>
        「{from}
        」が付いたすべてのファイルと、このタグを使うスマートフォルダが新しい名前に変わります。
      </Dialog.Description>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (problem || busy) return;
          if (to === from) return onClose();
          void run(async () => {
            await onRename(to);
            onClose();
          });
        }}
      >
        <label>
          新しい名前
          <input
            aria-label="新しいタグ名"
            autoFocus
            value={draft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        {merge && (
          <p className="tag-merge-note">
            「{to}」はすでにあります。保存すると「{from}」は「{to}
            」に統合され、なくなります。
          </p>
        )}
        <FieldError message={error || problem} />
        <div className="dialog-actions">
          <button type="submit" disabled={busy || !!problem}>
            {busy ? "処理中…" : merge ? "統合する" : "保存"}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
        </div>
      </form>
    </AppDialog>
  );
}
