import { open, type OpenDialogOptions } from "@tauri-apps/plugin-dialog";

declare global {
  interface Window {
    /**
     * Answers for the next open dialogs, set by the app's own e2e tests
     * (the system's dialog cannot be driven from the page).
     */
    __eaglecloneDialogAnswers?: (string | null)[];
  }
}

/** The system's dialog for choosing a file or folder. */
export async function openDialog(options: OpenDialogOptions) {
  const answers = window.__eaglecloneDialogAnswers;
  if (answers?.length) return answers.shift() ?? null;
  return open(options);
}
