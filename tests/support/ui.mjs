export const tile = (browser, id) => browser.$(`[data-asset-id="${id}"]`);
export const tree = (browser) => browser.$('[aria-label="参照フォルダ"]');
export const operationDialog = (browser) => browser.$(".operation-dialog");
export const contextMenu = (browser) => browser.$(".catalog-context-menu");

export async function menuItem(browser, label) {
  const menu = contextMenu(browser);
  await menu.waitForDisplayed();
  for (const item of await menu.$$("button[role^=menuitem]"))
    if ((await item.$(".context-label").getText()) === label) return item;
  throw Error(`no menu item ${label}`);
}

export async function clearAndType(browser, field, text) {
  await field.click();
  await browser.performActions([
    {
      type: "key",
      id: "clear-input",
      actions: [
        { type: "keyDown", value: "" },
        { type: "keyDown", value: "a" },
        { type: "keyUp", value: "a" },
        { type: "keyUp", value: "" },
        { type: "keyDown", value: "" },
        { type: "keyUp", value: "" },
      ],
    },
  ]);
  await browser.releaseActions();
  if (text !== undefined) await field.addValue(text);
}

export const tileNames = (browser) =>
  browser.execute(() =>
    Array.from(document.querySelectorAll(".tile .filename"), (element) =>
      element.innerText.trim(),
    ).sort(),
  );

export async function waitTileNames(browser, names, message) {
  await browser.waitUntil(
    async () => (await tileNames(browser)).join("|") === names.join("|"),
    {
      timeout: 10000,
      timeoutMsg: `${message}: got ${(await tileNames(browser)).join("|")}`,
    },
  );
}

export async function waitToast(browser, toast, text, timeoutMsg) {
  await browser.waitUntil(
    async () =>
      (await toast().isExisting()) && (await toast().getText()).includes(text),
    { timeout: 20000, timeoutMsg },
  );
}
