/** A reading problem with its own message for the reader. */
export class PdfReadError extends Error {}

/** The message shown when the PDF cannot be opened. */
export function loadError(error: unknown) {
  const name = error instanceof Error ? error.name : "";
  switch (name) {
    case "InvalidPDFException":
      return "PDFが破損しているか、PDFの形式が正しくありません。";
    case "MissingPDFException":
    case "ResponseException":
      return "PDFが見つからないか、参照先を読み取れません。";
    case "PasswordException":
      return "PDFのパスワードを確認できませんでした。";
    default:
      return error instanceof PdfReadError
        ? error.message
        : "PDFを読み込めませんでした。参照先を確認してください。";
  }
}
