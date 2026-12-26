/** Read a test copy through the OS's real paste shortcut. Keep the reader's
 * selection because the regression suite also checks selection restoration. */
export async function pasteClipboard(browser) {
  await browser.execute(() => {
    const selection = window.getSelection();
    const ranges = [];
    for (let i = 0; i < (selection?.rangeCount ?? 0); i++)
      ranges.push(selection.getRangeAt(i).cloneRange());
    const field = document.createElement("textarea");
    field.id = "pdf-test-paste-field";
    // Keep the real paste target outside normal flow and inside the active modal.
    Object.assign(field.style, { position: "fixed", top: "0", left: "0" });
    const active = document.activeElement;
    (
      document.querySelector(".external-viewer-dialog") ?? document.body
    ).appendChild(field);
    window.finishPdfTestPaste = () => {
      field.remove();
      active?.focus({ preventScroll: true });
      selection?.removeAllRanges();
      for (const range of ranges) {
        if (range.startContainer.isConnected && range.endContainer.isConnected)
          selection?.addRange(range);
      }
    };
    field.focus({ preventScroll: true });
  });
  try {
    const field = browser.$("#pdf-test-paste-field");
    await browser.keys(["Control", "v"]);
    await browser.waitUntil(async () => (await field.getValue()).length > 0);
    return await field.getValue();
  } finally {
    await browser.execute(() => {
      window.finishPdfTestPaste();
      delete window.finishPdfTestPaste;
    });
  }
}

export async function afterPdfClipboardWrite(app, action) {
  const sequence = await app.ipc("file_clipboard_sequence");
  await action();
  await app.browser.waitUntil(
    async () => (await app.ipc("file_clipboard_sequence")) !== sequence,
  );
  return pasteClipboard(app.browser);
}
