import { ask } from "@tauri-apps/plugin-dialog";

export async function confirmDiscardDocumentDraft(
  name: string,
  isPending: () => boolean,
  discard: () => void,
) {
  if (!isPending()) return;
  const confirmed = await ask(
    `「${name}」の未保存の下書きを破棄しますか？ 必要な内容は先にコピーしてください。`,
    {
      title: "下書きを破棄",
      kind: "warning",
      okLabel: "破棄",
      cancelLabel: "キャンセル",
    },
  );
  if (confirmed && isPending()) discard();
}
