import type { Asset } from "../generated/Asset";
import { notifyError, notifySuccess } from "../app/useNotifications";

export type Edits = Pick<Asset, "name" | "tags" | "note" | "rating">;
export const edits = ({ name, tags, note, rating }: Asset): Edits => ({
  name,
  tags,
  note,
  rating,
});
export const same = (a: Edits, b: Edits) =>
  a.name === b.name &&
  a.tags === b.tags &&
  a.note === b.note &&
  a.rating === b.rating;

export function createMetadataSaver(
  saved: { current: Edits },
  onSaving: (saving: boolean) => void,
) {
  let queue = Promise.resolve();
  return (
    asset: Asset,
    next: Edits,
    onSave: (value: Asset) => Promise<void>,
  ) => {
    if (!next.name.trim()) return queue;
    queue = queue.then(async () => {
      if (same(next, saved.current)) return;
      onSaving(true);
      try {
        await onSave({ ...asset, ...next });
        saved.current = next;
        notifySuccess("保存しました");
      } catch (error) {
        notifyError(String(error), "ファイル情報を保存できませんでした");
      } finally {
        onSaving(false);
      }
    });
    return queue;
  };
}
