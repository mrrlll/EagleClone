import { withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { clearAndType, tree } from "./support/ui.mjs";
// The app reopens where it was last time: a folder, a collection, a sidebar
// view; and falls back sensibly when that place is gone.

await withApp("restore-location", { register: false }, async (app) => {
  const { run, ipc, check } = app;
  let browser = app.browser;
  const sources = join(run, "References");
  await mkdir(join(sources, "Child", "Deeper"), { recursive: true });
  const svg = (fill) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="240"><rect width="200" height="240" fill="${fill}"/></svg>`;
  await writeFile(join(sources, "Top.svg"), svg("#a7bbba"));
  await writeFile(join(sources, "Child", "Inner.svg"), svg("#bc9d8b"));
  await writeFile(join(sources, "Child", "Deeper", "Deep.svg"), svg("#8d9baf"));

  const title = () => browser.$(".location-title strong").getText();
  const heading = () => browser.$(".folder-content-heading").getText();

  const job = await ipc("register_sources", { paths: [sources] });
  await browser.waitUntil(
    async () =>
      (await ipc("list_jobs")).find((j) => j.id === job)?.state === "completed",
    { timeout: 30000 },
  );
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 3);

  // A subfolder, shown with its own subfolders' contents.
  await tree(browser).$("button*=References").click();
  await browser.$('[aria-label="Childを開く"]').doubleClick();
  await browser.waitUntil(async () => (await title()) === "Child");
  await browser.$(".subfolder-recursive").click();
  await browser.waitUntil(async () => (await heading()).includes("(2)"));
  await browser.pause(300);
  browser = await app.restart();
  await browser.waitUntil(async () => (await title()) === "Child", {
    timeoutMsg: "reopened in Child",
  });
  await browser.waitUntil(async () => (await heading()).includes("(2)"), {
    timeoutMsg: "with the subfolder contents, as before",
  });
  assert.ok(
    await tree(browser).$("button*=Child").isExisting(),
    "tree expanded to Child",
  );
  check("reopens in the last folder, with its subfolder setting");

  // A collection.
  const create = await browser.$(".collection-create");
  await create.$("summary").click();
  const boardName = create.$('[aria-label="フォルダ名"]');
  await boardName.waitForDisplayed();
  await clearAndType(browser, boardName, "Board");
  assert.equal(await boardName.getValue(), "Board");
  await create.$("button=作成").click();
  const boardRow = browser.$(".collection-name*=Board");
  try {
    await boardRow.waitForDisplayed();
  } catch (error) {
    const names = (await ipc("collections")).map(
      (collection) => collection.name,
    );
    const messages = await browser
      .$$('[role="alert"]')
      .map((alert) => alert.getText());
    throw Error(
      `Saved collections: ${JSON.stringify(names)}. Alerts: ${JSON.stringify(messages)}.`,
      { cause: error },
    );
  }
  await boardRow.click();
  await browser.waitUntil(async () => (await title()) === "Board");
  await browser.pause(300);
  browser = await app.restart();
  await browser.waitUntil(async () => (await title()) === "Board", {
    timeoutMsg: "reopened in the collection",
  });
  check("reopens in the last collection");

  // A deleted collection falls back to すべて.
  const board = (await ipc("collections")).find((c) => c.name === "Board");
  await ipc("delete_collection", { id: board.id });
  await browser.pause(300);
  browser = await app.restart();
  await browser.waitUntil(async () => (await title()) === "すべて", {
    timeoutMsg: "deleted collection falls back to すべて",
  });
  check("a deleted collection falls back to すべて");

  // A sidebar view.
  await browser.$(".sidebar-views").$("button*=タグなし").click();
  await browser.waitUntil(async () => (await title()) === "タグなし");
  await browser.pause(300);
  browser = await app.restart();
  await browser.waitUntil(async () => (await title()) === "タグなし", {
    timeoutMsg: "reopened in タグなし",
  });
  check("reopens in the last sidebar view");

  // A folder removed on disk falls back to its registered root.
  await tree(browser).$("button*=References").click();
  await browser.$('[aria-label="Childを開く"]').doubleClick();
  await browser.waitUntil(async () => (await title()) === "Child");
  await app.close();
  await rm(join(sources, "Child"), { recursive: true });
  browser = await app.open();
  await browser.waitUntil(async () => (await title()) === "References", {
    timeoutMsg: "removed folder falls back to its registered root",
  });
  check("a folder removed on disk falls back to its registered root");
});
