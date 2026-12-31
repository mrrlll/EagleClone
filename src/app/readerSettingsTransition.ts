import type { AppSettings } from "../generated/AppSettings";
import { prepareReaderClose, type ReaderHandle } from "../viewer/ReaderHandle";

export function hasReaderTabs(settings: AppSettings) {
  return settings.paneLayout === "four" && settings.general.readerTabs;
}

type ReaderSettingsTransition = {
  handles: () => readonly (ReaderHandle | null)[];
  stage: () => Promise<{ commit: () => void; rollback: () => Promise<void> }>;
};

export async function saveReaderLayout(
  previous: AppSettings,
  next: AppSettings,
  save: (settings: AppSettings) => Promise<AppSettings>,
  enable: ReaderSettingsTransition,
  disable: ReaderSettingsTransition,
  confirmDiscard?: (count: number) => Promise<boolean>,
) {
  if (hasReaderTabs(previous) === hasReaderTabs(next)) return save(next);
  const transition = hasReaderTabs(next) ? enable : disable;
  if (!(await prepareReaderClose(transition.handles(), confirmDiscard))) {
    throw Error("保存または確認を完了できなかったため、表示設定を変更できませんでした。");
  }
  const staged = await transition.stage();
  let saved: AppSettings;
  try {
    saved = await save(next);
  } catch (error) {
    await staged.rollback();
    throw error;
  }
  staged.commit();
  return saved;
}
