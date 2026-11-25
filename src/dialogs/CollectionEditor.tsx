import { queryKeys } from "../queryKeys";
import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AppDialog, FieldError, useSubmit } from "./AppDialog";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { FilterEditor } from "../filters/Filters";
import { collectionParents, collectionPath } from "../collectionModel";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";

type Group = Extract<Filter, { kind: "all" | "any" }>;
export function CollectionEditor({
  collection,
  collections,
  onClose,
  onSaved,
  onDeleted,
  initialDelete,
}: {
  collection: Collection;
  collections: Collection[];
  onClose: () => void;
  onSaved: (c: Collection) => void;
  onDeleted: (id: string) => void;
  initialDelete?: boolean;
}) {
  const [name, setName] = useState(collection.name);
  const [parent, setParent] = useState(collection.parent_id ?? "");
  const [filter, setFilter] = useState<Group>(() =>
    collection.filter?.kind === "all" || collection.filter?.kind === "any"
      ? collection.filter
      : { kind: "all", rules: collection.filter ? [collection.filter] : [] },
  );
  const { busy, error, run } = useSubmit();
  const [confirmDelete, setConfirmDelete] = useState(initialDelete ?? false);
  const qc = useQueryClient();
  const parents = collectionParents(collections, collection.id);
  const hasChildren = collections.some((c) => c.parent_id === collection.id);
  async function refresh() {
    await Promise.all(
      [queryKeys.collections(), queryKeys.assetCollections(), queryKeys.assets(), queryKeys.selectionSummary()].map(
        (key) => qc.invalidateQueries({ queryKey: key }),
      ),
    );
  }
  function save() {
    return run(async () => {
      const result = await invoke("save_collection", {
        collection: {
          ...collection,
          name,
          parent_id: parent || null,
          filter: collection.filter ? filter : null,
        },
      });
      await refresh();
      onSaved(result);
      onClose();
    });
  }
  function remove() {
    return run(async () => {
      await invoke("delete_collection", { id: collection.id });
      await refresh();
      onDeleted(collection.id);
      onClose();
    });
  }
  return (
    <AppDialog
      onClose={onClose}
      busy={busy}
      className="operation-dialog collection-editor"
      onInteractOutside={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <Dialog.Title>
        {collection.filter ? "スマートフォルダを編集" : "フォルダを編集"}
      </Dialog.Title>
      <Dialog.Description>
        名前と階層を変更できます。分類の変更で元ファイルは移動しません。
      </Dialog.Description>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy} className="metadata-fields">
          <label>
            名前
            <input
              autoFocus
              required
              maxLength={256}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            親フォルダ
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">最上位</option>
              {parents.map((c) => (
                <option key={c.id} value={c.id}>
                  {collectionPath(c, collections)}
                </option>
              ))}
            </select>
          </label>
          {collection.filter && (
            <div className="smart-collection-rules">
              <FilterEditor value={filter} onChange={setFilter} />
            </div>
          )}
          <FieldError message={error} />
          <div className="collection-editor-actions">
            <button type="button" onClick={onClose}>
              キャンセル
            </button>
            <button type="submit">{busy ? "保存中…" : "変更を保存"}</button>
          </div>
        </fieldset>
      </form>
      <div className="collection-delete">
        {hasChildren ? (
          <small>サブフォルダを別の親へ移すと削除できます。</small>
        ) : confirmDelete ? (
          <>
            <p>
              このフォルダと所属の記録を削除します。画像・タグ・メモはライブラリに残ります。
            </p>
            <button disabled={busy} onClick={() => void remove()}>
              フォルダを削除
            </button>
            <button disabled={busy} onClick={() => setConfirmDelete(false)}>
              戻る
            </button>
          </>
        ) : (
          <button disabled={busy} onClick={() => setConfirmDelete(true)}>
            フォルダを削除…
          </button>
        )}
      </div>
    </AppDialog>
  );
}
