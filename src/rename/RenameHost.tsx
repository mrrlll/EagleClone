import { notifyError } from "../app/useNotifications";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { NameDialog, stemEnd } from "../NameDialog";
import type { Asset } from "../generated/Asset";
import { followRenamedFolder, isUnder, useRename } from "./renameStore";

const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
const extension = (name: string) => name.slice(stemEnd(name)).toLowerCase();

/**
 * 「名前を変更」 for a file or a real folder, from the right-click menus and
 * F2. The change is made on disk at once, as in Explorer.
 */
export function RenameHost({
  onAssetRenamed,
  onFolderRenamed,
}: {
  onAssetRenamed: (asset: Asset) => void;
  onFolderRenamed: (from: string, to: string) => void;
}) {
  const qc = useQueryClient();
  const request = useRename((s) => s.request);
  if (!request) return null;
  const close = () => useRename.setState({ request: null });
  if (request.kind === "file") {
    const { asset } = request;
    const current = fileName(asset.path);
    return (
      <NameDialog
        key={asset.id}
        onClose={close}
        request={{
          title: "名前を変更",
          value: current,
          selectStem: true,
          action: "変更",
          description:
            "ディスク上のファイル名を変更します。タグ・メモ・評価・フォルダへの所属はそのまま残ります。",
          submit: async (name) => {
            if (name === current) return;
            if (extension(name) !== extension(current))
              throw Error(
                `拡張子は変更できません（${extension(current) || "拡張子なし"} のままにしてください）`,
              );
            const plan = await invoke("plan_operation", {
              request: { kind: "rename", asset_id: asset.id, filename: name },
            });
            let done = await invoke("execute_operation", { id: plan.id });
            if (done.state === "needs_review") {
              // The journal can finish a rename whose disk move already succeeded.
              done = await invoke("execute_operation", { id: plan.id });
            }
            if (done.state !== "completed") {
              // The backend refuses cancellation after a successful disk move.
              await invoke("cancel_operation", { id: plan.id }).catch((error) =>
                notifyError(
                  String(error),
                  "未完了の名前変更を確認してください",
                ),
              );
              throw Error(
                done.items.find((i) => i.message)?.message ??
                  "名前を変更できませんでした",
              );
            }
            await qc.invalidateQueries({ queryKey: ["assets"] });
            void qc.invalidateQueries({ queryKey: ["folders"] });
            onAssetRenamed(await invoke("get_asset", { id: asset.id }));
          },
        }}
      />
    );
  }
  if (request.kind === "collection") {
    const { collection, restoreFocus } = request;
    return (
      <NameDialog
        key={collection.id}
        onClose={close}
        request={{
          title: "フォルダの名前を変更",
          value: collection.name,
          action: "変更",
          description: "ライブラリのフォルダ名を変更します。",
          onCloseAutoFocus: restoreFocus,
          submit: async (name) => {
            if (name === collection.name) return;
            await invoke("save_collection", {
              collection: { ...collection, name },
            });
            await qc.invalidateQueries({ queryKey: ["collections"] });
          },
        }}
      />
    );
  }
  const { path, afterCreate } = request;
  return (
    <NameDialog
      key={path}
      onClose={close}
      request={{
        title: "フォルダの名前を変更",
        value: fileName(path),
        action: "変更",
        preserveWhitespace: true,
        onCloseAutoFocus: afterCreate?.restoreFocus,
        onError: afterCreate
          ? (message) =>
              notifyError(message, "フォルダの名前を変更できませんでした")
          : undefined,
        description:
          "ディスク上のフォルダ名を変更します。中のファイルのタグ・メモ・評価・フォルダへの所属はそのまま残ります。",
        submit: async (name) => {
          const renamed = await invoke("rename_folder", { path, name });
          if (renamed === path) return;
          followRenamedFolder(path, renamed);
          // Lists of the old path would only fail (and be retried): drop them.
          qc.removeQueries({
            predicate: (q) =>
              q.queryKey.some(
                (part) => typeof part === "string" && isUnder(part, path),
              ),
          });
          onFolderRenamed(path, renamed);
          void qc.invalidateQueries();
        },
      }}
    />
  );
}
