import { queryKeys } from "../queryKeys";
import { fileName, stemEnd } from "../paths";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { NameDialog } from "../dialogs/NameDialog";
import type { Asset } from "../generated/Asset";
import { useRename } from "./renameStore";
import { renameDiskFolder, runNow } from "../useOperationPlanner";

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
            await runNow({ kind: "rename", asset_id: asset.id, filename: name });
            await qc.invalidateQueries({ queryKey: queryKeys.assets() });
            void qc.invalidateQueries({ queryKey: queryKeys.folders() });
            onAssetRenamed(await invoke("get_asset", { id: asset.id }));
          },
        }}
      />
    );
  }
  const { path } = request;
  return (
    <NameDialog
      key={path}
      onClose={close}
      request={{
        title: "フォルダの名前を変更",
        value: fileName(path),
        action: "変更",
        preserveWhitespace: true,
        description:
          "ディスク上のフォルダ名を変更します。中のファイルのタグ・メモ・評価・フォルダへの所属はそのまま残ります。",
        submit: (name) => renameDiskFolder(qc, path, name, onFolderRenamed),
      }}
    />
  );
}
