import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ConfirmRequest } from "../app/ConfirmDialog";
import { notifyError, notifySuccess } from "../app/useNotifications";
import { invoke } from "../ipc";
import { queryKeys } from "../queryKeys";

export function SerialRelink({
  missingView,
  onConfirm,
}: {
  missingView: boolean;
  onConfirm: (request: ConfirmRequest) => void;
}) {
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const available = useQuery({
    queryKey: queryKeys.serialRelinkAvailable(),
    queryFn: () => invoke("serial_relink_available"),
  });

  async function check() {
    setChecking(true);
    try {
      const preview = await invoke("serial_relink_preview");
      if (!preview.files && !preview.sources) {
        notifySuccess("まとめて再リンクできる項目はありません");
        return;
      }
      onConfirm({
        title: "まとめて再リンク",
        message: `同じ場所で確認できたファイル ${preview.files.toLocaleString()} 件と参照元フォルダ ${preview.sources.toLocaleString()} 件のリンクを復旧しますか？`,
        warning: preview.remaining_files
          ? `${preview.remaining_files.toLocaleString()} 件はリンク切れのまま残ります。`
          : undefined,
        action: "再リンクする",
        run: async () => {
          const applied = await invoke("apply_serial_relinks", {
            revision: preview.revision,
          });
          await client.invalidateQueries();
          notifySuccess(
            `ファイル ${applied.files.toLocaleString()} 件、参照元フォルダ ${applied.sources.toLocaleString()} 件を復旧しました`,
          );
        },
      });
    } catch (error) {
      notifyError(String(error));
    } finally {
      setChecking(false);
    }
  }

  if (!missingView && !available.data) return null;
  return (
    <div className="link-notice" role="status">
      <span>
        {available.data
          ? "ボリュームの識別情報が変わりました。同じ場所にあるファイルを再リンクできます。"
          : "元の場所にあるファイルを確認できます。"}
      </span>
      <button type="button" disabled={checking} onClick={check}>
        {checking ? "確認中…" : "まとめて再リンク"}
      </button>
    </div>
  );
}
