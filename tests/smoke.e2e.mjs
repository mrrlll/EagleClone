import { withApp } from "./support/app.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, stat, rename, readFile } from "node:fs/promises";
import { join } from "node:path";

// Run against an embedded production frontend and real Rust commands; no IPC mocks.
test(
  "Windows app: images, selection, bulk editing, navigation and full preview",
  { timeout: 150_000 },
  async () => {
    await withApp(
      "smoke",
      {
        register: false,
        binary: process.env.EAGLECLONE_E2E_BINARY,
        runPrefix: "e2e-",
        env: { EAGLECLONE_TEST_RANGE_DELAY_MS: "600" },
      },
      async (app) => {
        const { run, ipc, restart } = app;
        const originals = join(run, "日本語📷");
        await mkdir(join(originals, "子フォルダ"), { recursive: true });
        for (let i = 0; i < 30; i++) {
          const [imageWidth, imageHeight] =
            i < 24
              ? [320, 200]
              : [
                  [180, 600],
                  [700, 180],
                  [400, 400],
                  [240, 360],
                  [900, 100],
                  [40, 800],
                ][i - 24];
          await writeFile(
            join(originals, `素材${String(i).padStart(2, "0")}.svg`),
            `<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}"><rect width="${imageWidth}" height="${imageHeight}" fill="hsl(${i * 12},50%,35%)"/><circle cx="${imageWidth / 2}" cy="${imageHeight / 2}" r="${Math.min(imageWidth, imageHeight) * 0.3}" fill="#d5e4f0"/></svg>`,
          );
        }
        let browser = app.browser;
        try {
          assert.match(await browser.$("h1").getText(), /EagleClone/);
          assert.ok(
            (await stat(join(run, "library", "webview"))).isDirectory(),
            "WebView test profile must be isolated",
          );
          await ipc("register_sources", { paths: [originals] });
          await browser.waitUntil(
            async () => (await browser.$$(".tile img")).length > 0,
            { timeout: 30_000, timeoutMsg: "No generated thumbnails rendered" },
          );
          await browser.waitUntil(
            async () =>
              browser.execute(() =>
                [...document.querySelectorAll(".tile img")].every(
                  (img) => img.complete && img.naturalWidth > 0,
                ),
              ),
            { timeout: 30_000 },
          );
          const tiles = await browser.$$(".tile");
          assert.ok(tiles.length > 2);
          await tiles[0].click();
          await browser.waitUntil(
            async () =>
              (await browser.$$('.tile[aria-selected="true"]')).length === 1,
          );
          async function expectMultiSelection(count) {
            await browser.$(".multi-inspector h2").waitForDisplayed();
            await browser.waitUntil(
              async () =>
                (await browser.$(".multi-inspector h2").getText()) ===
                `${count} 件を選択中`,
              {
                timeoutMsg: `The inspector did not show ${count} selected files`,
              },
            );
          }
          async function pressGridKey(key, shift = false) {
            await browser.performActions([
              {
                type: "key",
                id: "grid-navigation",
                actions: [
                  ...(shift ? [{ type: "keyDown", value: "\uE008" }] : []),
                  { type: "keyDown", value: key },
                  { type: "keyUp", value: key },
                  ...(shift ? [{ type: "keyUp", value: "\uE008" }] : []),
                ],
              },
            ]);
            await browser.releaseActions();
          }
          async function expectGridFocus(id) {
            await browser.waitUntil(
              async () =>
                browser.execute(
                  (id) =>
                    document.activeElement?.getAttribute("data-asset-id") ===
                    id,
                  id,
                ),
              { timeout: 10000, timeoutMsg: `Grid focus did not reach ${id}` },
            );
          }
          const gridOrder = (
            await ipc("search_assets", {
              request: {
                filter: { kind: "all", rules: [] },
                sort: "name",
                descending: false,
                offset: 0,
              },
            })
          ).items.map((asset) => asset.id);
          const columnCount = await browser.execute(
            () =>
              document.querySelector('.canvas [role="row"]').children.length,
          );
          await pressGridKey("\uE014"); // ArrowRight
          await expectGridFocus(gridOrder[1]);
          await pressGridKey("\uE015"); // ArrowDown follows the current grid width.
          await expectGridFocus(gridOrder[1 + columnCount]);
          await pressGridKey("\uE013");
          await expectGridFocus(gridOrder[1]);
          await pressGridKey("\uE011"); // Home
          await expectGridFocus(gridOrder[0]);
          // Tauri's invoke property is readonly. Delay the actual Rust response in
          // the isolated test build, and verify that the delay is really active.
          const rangeStart = Date.now();
          await ipc("freeze_range", {
            request: {
              filter: { kind: "all", rules: [] },
              sort: "name",
              descending: false,
              offset: 0,
            },
            anchorId: gridOrder[0],
            targetId: gridOrder[1],
            addTo: null,
          });
          const responseMs = Date.now() - rangeStart;
          assert.ok(
            responseMs >= 550,
            `Rust response delay was not active: ${responseMs}ms`,
          );
          console.log(`Verified Rust range-response delay: ${responseMs}ms`);
          await pressGridKey("\uE014", true);
          await expectMultiSelection(2);
          await expectGridFocus(gridOrder[1]);
          await pressGridKey("\uE011");
          await expectGridFocus(gridOrder[0]);
          await browser.performActions([
            {
              type: "key",
              id: "range-keyboard",
              actions: [{ type: "keyDown", value: "\uE008" }],
            },
          ]);
          await tiles[2].click();
          await browser.releaseActions();
          await expectMultiSelection(3);
          await browser.$(".multi-bulk-edit").click();
          const dialog = await browser.$('[role="dialog"]');
          await dialog.waitForDisplayed();
          await dialog.$("label*=タグを変更").click();
          await dialog
            .$('[aria-label="一括タグ"]')
            .setValue("日本語タグ,確認済み");
          await dialog.$("button=選択した画像へ適用").click();
          await dialog.waitForDisplayed({ reverse: true });
          const tags = await ipc("list_tags");
          assert.equal(tags.find((t) => t.name === "日本語タグ")?.count, 3);
          await browser.$('[aria-label="ライブラリの操作"]').click();
          await browser.$(".library-menu").$("button=検索結果を全選択").click();
          await expectMultiSelection(30);
          await browser.$('[aria-label="表示と並べ替え"]').click();
          await browser.$('[aria-label="リスト"]').click();
          await browser.$('[aria-label="表示と並べ替え"]').click();
          await browser.$(".asset-list").waitForDisplayed();
          await browser.$(".tile").click();
          await pressGridKey("\uE00C"); // Escape clears the selection in the list.
          await browser.waitUntil(
            async () =>
              (await browser.$$('.tile[aria-selected="true"]')).length === 0,
          );
          await browser.$(".tile").click();
          await pressGridKey("\uE015");
          await expectGridFocus(gridOrder[1]);
          await browser.$(".tile").doubleClick();
          const preview = await browser.$(".image-popup");
          await preview.waitForDisplayed();
          await browser.waitUntil(
            async () =>
              browser.execute(() =>
                [...document.querySelectorAll(".image-popup .full-image")].some(
                  (img) => img.complete && img.naturalWidth === 320,
                ),
              ),
            {
              timeout: 15_000,
              timeoutMsg: "Full-resolution media protocol did not render",
            },
          );
          const stage = preview.$(".image-popup-stage");
          const imageMenu = preview.$(".image-context-menu");
          await stage.click({ button: "right" });
          const scale = Number(await stage.getAttribute("data-scale"));
          await imageMenu.$("button*=拡大").click();
          await browser.waitUntil(
            async () => Number(await stage.getAttribute("data-scale")) > scale,
          );
          async function openAnnotations() {
            await stage.click({ button: "right" });
            const item = imageMenu.$("button=画像に注釈");
            await item.waitForEnabled();
            await item.click();
          }
          const annotationOriginal = join(originals, "素材00.svg");
          const annotationBytes = await readFile(annotationOriginal);
          await openAnnotations();
          const annotations = await browser.$(".annotation-dialog");
          await annotations.waitForDisplayed();
          await annotations.$(".annotation-overlay").waitForDisplayed();
          async function drawAnnotation(points) {
            const canvas = await annotations.$(".annotation-overlay");
            const size = await canvas.getSize();
            await browser.performActions([
              {
                type: "pointer",
                id: "annotation-pointer",
                parameters: { pointerType: "mouse" },
                actions: [
                  {
                    type: "pointerMove",
                    origin: canvas,
                    x: Math.round(points[0][0] * size.width),
                    y: Math.round(points[0][1] * size.height),
                  },
                  { type: "pointerDown", button: 0 },
                  ...points.slice(1).map(([x, y]) => ({
                    type: "pointerMove",
                    origin: canvas,
                    x: Math.round(x * size.width),
                    y: Math.round(y * size.height),
                    duration: 150,
                  })),
                  { type: "pointerUp", button: 0 },
                ],
              },
            ]);
            await browser.releaseActions();
          }
          await drawAnnotation([
            [-0.3, -0.3],
            [0.1, 0.1],
          ]);
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 1,
          );
          await annotations.$("button=ラベル").click();
          const annotationText = await annotations.$(
            '[aria-label="注釈の文字"]',
          );
          await annotationText.click();
          await browser.performActions([
            {
              type: "key",
              id: "annotation-text",
              actions: [
                { type: "keyDown", value: "\uE009" },
                { type: "keyDown", value: "a" },
                { type: "keyUp", value: "a" },
                { type: "keyUp", value: "\uE009" },
                { type: "keyDown", value: "\uE003" },
                { type: "keyUp", value: "\uE003" },
              ],
            },
          ]);
          await browser.releaseActions();
          await annotationText.addValue("確認😀");
          assert.equal(await annotationText.getValue(), "確認😀");
          await drawAnnotation([[0.15, -0.1]]);
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 2,
          );
          await annotations.$("button=保存").click();
          await browser.waitUntil(async () =>
            (await annotations.getText()).includes("保存しました"),
          );
          const annotationPage = await ipc("annotation_layers", {
            assetId: gridOrder[0],
            offset: 0,
          });
          assert.equal(annotationPage.total, 1);
          const annotationId = annotationPage.layers[0].id;
          const annotationSaved = await ipc("annotation_layer", {
            assetId: gridOrder[0],
            id: annotationId,
          });
          assert.deepEqual(
            annotationSaved.shapes.map((shape) => shape.geometry.kind),
            ["rectangle", "label"],
          );
          assert.equal(annotationSaved.shapes[1].geometry.text, "確認😀");
          assert.deepEqual(await readFile(annotationOriginal), annotationBytes);
          await annotations.$('[aria-label="注釈を閉じる"]').click();
          await annotations.waitForDisplayed({ reverse: true });
          await openAnnotations();
          await annotations.waitForDisplayed();
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 2,
          );
          await annotations.$("button=手描き").click();
          await drawAnnotation([
            [-0.1, 0.2],
            [0, 0.3],
            [0.2, 0.25],
          ]);
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 3,
          );
          await annotations.$("button=元に戻す").click();
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 2,
          );
          await annotations.$("button=やり直す").click();
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 3,
          );
          await annotations.$("button=選択・移動").click();
          const rectangle = await annotations.$(".annotation-shape rect");
          await browser.performActions([
            {
              type: "pointer",
              id: "annotation-move",
              parameters: { pointerType: "mouse" },
              actions: [
                { type: "pointerMove", origin: rectangle, x: 0, y: 0 },
                { type: "pointerDown", button: 0 },
                {
                  type: "pointerMove",
                  origin: "pointer",
                  x: 20,
                  y: 20,
                  duration: 250,
                },
                { type: "pointerUp", button: 0 },
              ],
            },
          ]);
          await browser.releaseActions();
          await annotations.$("button=保存").click();
          await browser.waitUntil(async () =>
            (await annotations.getText()).includes("保存しました"),
          );
          const annotationMoved = await ipc("annotation_layer", {
            assetId: gridOrder[0],
            id: annotationId,
          });
          assert.ok(
            annotationMoved.shapes[0].geometry.x >
              annotationSaved.shapes[0].geometry.x,
          );
          assert.equal(annotationMoved.shapes.length, 3);
          await browser.saveScreenshot(join(run, "annotations.png"));
          await annotations.$('[aria-label="注釈を閉じる"]').click();
          await annotations.waitForDisplayed({ reverse: true });
          await writeFile(
            annotationOriginal,
            annotationBytes.toString().replace("#d5e4f0", "#445566"),
          );
          const annotationChangedBytes = await readFile(annotationOriginal);
          await openAnnotations();
          await annotations.$(".annotation-warning").waitForDisplayed();
          await annotations
            .$('.annotation-warning input[type="checkbox"]')
            .click();
          await annotations.$("button=保存").click();
          await browser.waitUntil(
            async () =>
              (
                await ipc("annotation_layer", {
                  assetId: gridOrder[0],
                  id: annotationId,
                })
              ).stale === false,
          );
          assert.deepEqual(
            await readFile(annotationOriginal),
            annotationChangedBytes,
          );
          await browser.waitUntil(async () =>
            (await annotations.getText()).includes("保存しました"),
          );
          const concurrentAnnotation = await ipc("annotation_layer", {
            assetId: gridOrder[0],
            id: annotationId,
          });
          await ipc("delete_annotation_layer", {
            assetId: gridOrder[0],
            id: annotationId,
            revision: concurrentAnnotation.revision,
          });
          await annotations.$('[aria-label="注釈名"]').setValue("競合確認");
          await annotations.$("button=保存").click();
          await annotations.$(".annotation-error").waitForDisplayed();
          assert.match(
            await annotations.$(".annotation-error").getText(),
            /削除|移動/,
          );
          await annotations.$("button=編集を破棄して読み直す").click();
          await browser.waitUntil(
            async () =>
              (await annotations.$$(".annotation-shape")).length === 0,
          );
          await annotations.$(".annotation-error").waitForDisplayed();
          assert.equal(await annotations.$("button=保存").isEnabled(), false);
          await annotations.$("button=新しいレイヤー").click();
          await annotations.$(".annotation-overlay").waitForDisplayed();
          await annotations.$("button=ラベル").click();
          await drawAnnotation([[0, 0]]);
          await annotations.$("button=保存").click();
          await browser.waitUntil(async () =>
            (await annotations.getText()).includes("保存しました"),
          );
          assert.equal(
            (
              await ipc("annotation_layers", {
                assetId: gridOrder[0],
                offset: 0,
              })
            ).total,
            1,
          );
          assert.deepEqual(
            await readFile(annotationOriginal),
            annotationChangedBytes,
          );
          await annotations.$('[aria-label="注釈を閉じる"]').click();
          await annotations.waitForDisplayed({ reverse: true });
          await stage.click();
          await preview.waitForDisplayed({ reverse: true });
          await browser
            .$('[aria-label="参照フォルダ"] button[aria-expanded]')
            .click();
          await browser.$("button*=子フォルダ").waitForDisplayed();
          await browser.switchToWindow(await browser.getWindowHandle());
          await browser.$("main header strong").click();
          await browser.execute(() => {
            window.__dragTrace = [];
            for (const type of [
              "pointerdown",
              "pointermove",
              "pointerup",
              "pointercancel",
              "dragstart",
              "dragend",
            ]) {
              document.addEventListener(
                type,
                (event) => {
                  if (window.__dragTrace.length >= 300) return;
                  window.__dragTrace.push({
                    type,
                    x: event.clientX,
                    y: event.clientY,
                    target: event.target.className,
                    buttons: event.buttons,
                    focused: document.hasFocus(),
                    dragging: [
                      ...document.querySelectorAll("[data-dragging]"),
                    ].map((e) => e.dataset.assetId),
                    drop: [
                      ...document.querySelectorAll("[data-drop-target]"),
                    ].map((e) => e.textContent),
                  });
                },
                true,
              );
            }
          });
          async function dragTo(source, target) {
            await source.scrollIntoView({ block: "nearest" });
            await target.scrollIntoView({ block: "nearest" });
            await browser.performActions([
              {
                type: "pointer",
                id: "organize-pointer",
                parameters: { pointerType: "mouse" },
                actions: [
                  { type: "pointerMove", origin: source, x: 0, y: 0 },
                  { type: "pointerDown", button: 0 },
                  { type: "pause", duration: 150 },
                  {
                    type: "pointerMove",
                    origin: "pointer",
                    x: 12,
                    y: 0,
                    duration: 150,
                  },
                  {
                    type: "pointerMove",
                    origin: target,
                    x: 0,
                    y: 0,
                    duration: 600,
                  },
                  { type: "pause", duration: 200 },
                ],
              },
            ]);
            try {
              await browser.waitUntil(
                async () => {
                  if (
                    (await target.getAttribute("data-drop-target")) === "true"
                  )
                    return true;
                  await browser.performActions([
                    {
                      type: "pointer",
                      id: "organize-pointer",
                      parameters: { pointerType: "mouse" },
                      actions: [
                        {
                          type: "pointerMove",
                          origin: "pointer",
                          x: 1,
                          y: 0,
                          duration: 50,
                        },
                      ],
                    },
                  ]);
                  return false;
                },
                {
                  timeout: 3000,
                  interval: 100,
                  timeoutMsg:
                    "Drop destination did not highlight while the pointer was held",
                },
              );
              await browser.performActions([
                {
                  type: "pointer",
                  id: "organize-pointer",
                  parameters: { pointerType: "mouse" },
                  actions: [{ type: "pointerUp", button: 0 }],
                },
              ]);
            } finally {
              await browser.releaseActions();
            }
          }
          // Tags are no longer listed in the sidebar (see すべてのタグ), so there
          // is no tag drop target; folders and real folders still accept drops.
          const create = browser.$(".collection-create");
          await create.$("summary").click();
          await create.$('[aria-label="フォルダ名"]').setValue("D&D分類");
          await create.$("button=作成").click();
          await browser.waitUntil(
            async () =>
              (await browser.$(".location-title strong").getText()) ===
              "D&D分類",
          );
          const collection = (await ipc("collections")).find(
            (entry) => entry.name === "D&D分類",
          );
          await browser.$(".sidebar-views .nav-row").click();
          await browser.$(".tile").waitForDisplayed();
          await dragTo(
            (await browser.$$(".tile"))[4],
            await browser.$("button*=D&D分類"),
          );
          await browser.waitUntil(
            async () =>
              (
                await ipc("search_assets", {
                  request: {
                    filter: { kind: "collection", id: collection.id },
                    sort: "name",
                    descending: false,
                    offset: 0,
                  },
                })
              ).total === 1,
            { timeoutMsg: "Pointer drag did not assign collection" },
          );
          await dragTo(
            (await browser.$$(".tile"))[3],
            await browser.$("button*=子フォルダ"),
          );
          const operation = await browser.$('[role="dialog"]');
          await operation.waitForDisplayed();
          assert.match(await operation.getText(), /子フォルダ/);
          assert.ok(
            (await stat(join(originals, "素材03.svg"))).isFile(),
            "A folder drop must await confirmation before moving the original",
          );
          await operation.$("button=戻る").click();
          await browser.$(".tile").click();
          await browser.keys(["Control", "Shift", "Space"]);
          await browser
            .$(".organizer-drag-overlay")
            .waitForDisplayed({ timeoutMsg: "Keyboard sensor did not start" });
          await browser.keys("Escape");
          await browser
            .$(".organizer-drag-overlay")
            .waitForDisplayed({ reverse: true });
          const originalPath = join(originals, "素材00.svg");
          const first = (
            await ipc("search_assets", {
              request: {
                filter: { kind: "text", value: "素材00.svg" },
                offset: 0,
                sort: "name",
                descending: false,
              },
            })
          ).items.find((a) => a.path.endsWith("素材00.svg"));
          const previousBytes = await readFile(originalPath);
          const backup = join(originals, "遅延保存バックアップ.svg");
          await rename(originalPath, backup);
          await browser.waitUntil(
            async () =>
              (await ipc("get_asset", { id: first.id })).path.endsWith(
                "遅延保存バックアップ.svg",
              ),
            {
              timeout: 20_000,
              timeoutMsg: "Native watcher did not follow external rename",
            },
          );
          const replacementBytes = Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#bada55"/></svg>',
          );
          const confirmLink = async (dialog, choice) => {
            // The review can appear before the watcher and thumbnail work
            // finish writing the same library.
            await browser.waitUntil(
              async () =>
                (await ipc("list_jobs")).every((job) =>
                  ["completed", "failed", "cancelled"].includes(job.state),
                ),
              { timeout: 20000, timeoutMsg: "Background jobs did not finish" },
            );
            await dialog.$(`input[value="${choice}"]`).click();
            await dialog.$("button=この内容で確定").click();
            await dialog.waitForDisplayed({ reverse: true });
          };
          await writeFile(originalPath, replacementBytes);
          await browser
            .$("button=参照の引き継ぎを確認")
            .waitForDisplayed({ timeout: 20_000 });
          await browser.$("button=参照の引き継ぎを確認").click();
          const linkDialog = await browser.$('[role="dialog"]');
          await linkDialog.waitForDisplayed();
          await browser.$('input[value="use_replacement"]').waitForDisplayed();
          await browser.saveScreenshot(join(run, "link-review.png"));
          await confirmLink(linkDialog, "use_replacement");
          const adopted = await ipc("get_asset", { id: first.id });
          assert.ok(adopted.path.endsWith("素材00.svg"));
          assert.equal(adopted.tags, first.tags);
          assert.deepEqual(await readFile(originalPath), replacementBytes);
          assert.deepEqual(await readFile(backup), previousBytes);
          assert.equal(await ipc("link_review_count"), 0);
          const secondBackup = join(originals, "別の外部改名.svg");
          await rename(originalPath, secondBackup);
          await browser.waitUntil(
            async () =>
              (await ipc("get_asset", { id: first.id })).path.endsWith(
                "別の外部改名.svg",
              ),
            { timeout: 20_000 },
          );
          await writeFile(originalPath, replacementBytes);
          await browser
            .$("button=参照の引き継ぎを確認")
            .waitForDisplayed({ timeout: 20_000 });
          await browser.$("button=参照の引き継ぎを確認").click();
          await browser.$('input[value="keep_renamed"]').waitForDisplayed();
          await confirmLink(browser.$('[role="dialog"]'), "keep_renamed");
          assert.ok(
            (await ipc("get_asset", { id: first.id })).path.endsWith(
              "別の外部改名.svg",
            ),
          );
          assert.equal(await ipc("link_review_count"), 0);
          const outside = join(run, "監視対象外");
          await mkdir(outside);
          const movedOutside = join(outside, "同じFile ID.svg");
          await rename(secondBackup, movedOutside);
          // Both filesystem changes finish before waiting for the watcher. This
          // exercises File ID lookup rather than discovering a rename in a root.
          await writeFile(secondBackup, previousBytes);
          await browser
            .$("button=参照の引き継ぎを確認")
            .waitForDisplayed({ timeout: 20_000 });
          await browser.$("button=参照の引き継ぎを確認").click();
          await browser.$('input[value="keep_renamed"]').waitForDisplayed();
          assert.match(
            await browser.$('[role="dialog"]').getText(),
            /監視対象外/,
          );
          await browser.saveScreenshot(join(run, "outside-root-review.png"));
          await confirmLink(browser.$('[role="dialog"]'), "keep_renamed");
          const followed = await ipc("get_asset", { id: first.id });
          assert.ok(followed.path.endsWith("監視対象外\\同じFile ID.svg"));
          assert.equal(followed.tags, first.tags);
          assert.deepEqual(await readFile(movedOutside), replacementBytes);
          assert.deepEqual(await readFile(secondBackup), previousBytes);
          assert.equal(await ipc("link_review_count"), 0);
          await browser.$("button*=日本語📷").click();
          const tracked = (
            await ipc("search_assets", {
              request: {
                filter: { kind: "text", value: "素材01.svg" },
                offset: 0,
                sort: "name",
                descending: false,
              },
            })
          ).items.find((asset) => asset.path.endsWith("素材01.svg"));
          const trackedBytes = await readFile(join(originals, "素材01.svg"));
          const rootParent = join(run, "フォルダの移動先");
          await mkdir(rootParent);
          const renamedRoot = join(rootParent, "改名後の登録フォルダ");
          await rename(originals, renamedRoot);
          await browser.waitUntil(
            async () =>
              (await ipc("sources")).some((source) =>
                source.path.endsWith("改名後の登録フォルダ"),
              ),
            {
              timeout: 20_000,
              timeoutMsg:
                "Registered root did not follow its directory File ID",
            },
          );
          const rootButton = await browser.$("button*=改名後の登録フォルダ");
          await rootButton.waitForDisplayed({ timeout: 20_000 });
          await browser.waitUntil(
            async () =>
              (await browser.$("main header strong").getText()).includes(
                "改名後の登録フォルダ",
              ),
            {
              timeout: 20_000,
              timeoutMsg:
                "Selected folder did not follow its registered root identity",
            },
          );
          const newImage = join(
            renamedRoot,
            "子フォルダ",
            "移動後にも自動登録.svg",
          );
          await writeFile(newImage, replacementBytes);
          await browser.waitUntil(
            async () =>
              (
                await ipc("search_assets", {
                  request: {
                    filter: { kind: "text", value: "移動後にも自動登録.svg" },
                    offset: 0,
                    sort: "name",
                    descending: false,
                  },
                })
              ).total === 1,
            {
              timeout: 20_000,
              timeoutMsg:
                "Recursive native watch did not continue after root rename",
            },
          );
          await browser.$(".navigation-scroll").$("button=子フォルダ").click();
          await browser
            .$(
              "//span[contains(@class,'filename') and text()='移動後にも自動登録.svg']",
            )
            .waitForDisplayed({ timeout: 20_000 });
          const added = (
            await ipc("search_assets", {
              request: {
                filter: { kind: "text", value: "移動後にも自動登録.svg" },
                offset: 0,
                sort: "name",
                descending: false,
              },
            })
          ).items[0];
          await browser.waitUntil(
            async () =>
              browser.execute((id) => {
                const image = document.querySelector(
                  `[data-asset-id="${id}"] img`,
                );
                return image?.complete && image.naturalWidth === 80;
              }, added.id),
            {
              timeout: 20_000,
              timeoutMsg: "The post-rename image thumbnail did not decode",
            },
          );
          await rootButton.click();
          await browser.waitUntil(
            async () =>
              (await browser.$(".location-title strong").getText()) ===
              "改名後の登録フォルダ",
          );
          const trackedAfter = await ipc("get_asset", { id: tracked.id });
          assert.ok(trackedAfter.path.includes("改名後の登録フォルダ"));
          assert.equal(trackedAfter.tags, tracked.tags);
          assert.deepEqual(
            await readFile(join(renamedRoot, "素材01.svg")),
            trackedBytes,
          );
          assert.equal((await ipc("sources")).length, 1);
          await browser.saveScreenshot(join(run, "root-rename.png"));
          await browser.saveScreenshot(join(run, "library.png"));
          await browser.$('[aria-label="表示と並べ替え"]').click();
          await browser.$('[aria-label="タイル"]').click();
          await browser.$('[aria-label="表示と並べ替え"]').click();
          await browser.$('.canvas.masonry[role="listbox"]').waitForDisplayed();
          await browser.execute(() => {
            document.querySelector(".canvas").scrollTop = 0;
          });
          await browser.$(".aspect-tile").click();
          const sameLane = await browser.execute(() => {
            const first = document.querySelector(".masonry-cell");
            return [
              ...document.querySelectorAll(
                `.masonry-cell[data-lane="${first.dataset.lane}"] .tile`,
              ),
            ].map((tile) => tile.dataset.assetId);
          });
          assert.ok(sameLane.length >= 2);
          await pressGridKey("\uE015");
          await expectGridFocus(sameLane[1]);
          await pressGridKey("\uE013");
          await expectGridFocus(sameLane[0]);
          const rootSource = (await ipc("sources"))[0].path;
          const current = await ipc("search_assets", {
            request: {
              filter: { kind: "source", path: rootSource },
              sort: "name",
              descending: false,
              offset: 0,
            },
          });
          await pressGridKey("\uE010");
          await expectGridFocus(current.items.at(-1).id);
          await browser.waitUntil(
            async () =>
              browser.execute(() => {
                const viewport = document
                  .querySelector(".canvas")
                  .getBoundingClientRect();
                const visible = [
                  ...document.querySelectorAll(".masonry-cell img"),
                ].filter((image) => {
                  const rect = image.getBoundingClientRect();
                  return (
                    rect.bottom > viewport.top && rect.top < viewport.bottom
                  );
                });
                return (
                  visible.length > 0 &&
                  visible.every(
                    (image) => image.complete && image.naturalWidth > 0,
                  )
                );
              }),
            { timeout: 15000 },
          );
          const aspectGeometry = await browser.execute(() =>
            [...document.querySelectorAll(".masonry-cell")].map((cell) => {
              const image = cell.querySelector("img");
              const rect = image?.getBoundingClientRect();
              return {
                height: cell.querySelector(".picture").getBoundingClientRect()
                  .height,
                displayRatio: rect?.width / rect?.height,
                naturalRatio: image?.naturalWidth / image?.naturalHeight,
              };
            }),
          );
          assert.ok(
            Math.max(...aspectGeometry.map((cell) => cell.height)) >
              Math.min(...aspectGeometry.map((cell) => cell.height)) * 2,
          );
          for (const cell of aspectGeometry) {
            if (Number.isFinite(cell.naturalRatio) && cell.naturalRatio > 0) {
              assert.ok(
                Math.abs(cell.displayRatio - cell.naturalRatio) < 0.03,
                JSON.stringify(cell),
              );
            }
          }
          await browser.saveScreenshot(join(run, "masonry.png"));
          const sizeInput = await browser.$('[aria-label="サムネイルサイズ"]');
          await sizeInput.click();
          await pressGridKey("\uE010");
          await browser.waitUntil(
            async () => Number(await sizeInput.getValue()) === 280,
          );
          const largeWidth = await browser.$(".masonry-cell").getSize("width");
          await pressGridKey("\uE011");
          await browser.waitUntil(
            async () => Number(await sizeInput.getValue()) === 100,
          );
          await browser.waitUntil(
            async () =>
              (await browser.$(".masonry-cell").getSize("width")) < largeWidth,
          );
          await browser.execute(() => {
            document.querySelector(".canvas").scrollTop = 0;
          });
          const masonryFirst = await browser.$(".aspect-tile");
          await masonryFirst.click();
          const classifiedId = await masonryFirst.getAttribute("data-asset-id");
          await dragTo(masonryFirst, await browser.$("button*=D&D分類"));
          await browser.waitUntil(async () =>
            (
              await ipc("search_assets", {
                request: {
                  filter: { kind: "collection", id: collection.id },
                  sort: "name",
                  descending: false,
                  offset: 0,
                },
              })
            ).items.some((asset) => asset.id === classifiedId),
          );
          await browser.refresh();
          await browser
            .$('.canvas.masonry[role="listbox"]')
            .waitForDisplayed({ timeout: 15000 });
          assert.equal(
            await browser
              .$('[aria-label="タイル"]')
              .getAttribute("aria-pressed"),
            "true",
          );
          assert.equal(
            Number(
              await browser.$('[aria-label="サムネイルサイズ"]').getValue(),
            ),
            100,
          );
          await browser.waitUntil(
            async () => (await ipc("get_preferences"))?.view === "masonry",
          );
          const savedPreferences = await ipc("get_preferences");
          const legacyPreferences = {
            ...savedPreferences,
            view: "list",
            size: 175,
            leftWidth: 240.5,
            rightWidth: 320.25,
          };
          await browser.execute(
            (preferences) =>
              localStorage.setItem(
                "eagleclone.preferences",
                JSON.stringify({ state: preferences, version: 1 }),
              ),
            legacyPreferences,
          );
          await ipc("clear_preferences");
          await browser.refresh();
          await browser.$(".asset-list").waitForDisplayed({ timeout: 15000 });
          await browser.waitUntil(
            async () => (await ipc("get_preferences"))?.size === 175,
          );
          assert.deepEqual(await ipc("get_preferences"), legacyPreferences);
          await browser.execute(() =>
            localStorage.setItem(
              "eagleclone.preferences",
              JSON.stringify({
                state: { view: "grid", size: 230 },
                version: 1,
              }),
            ),
          );
          await browser.refresh();
          await browser.$(".asset-list").waitForDisplayed({ timeout: 15000 });
          assert.equal(
            Number(
              await browser.$('[aria-label="サムネイルサイズ"]').getValue(),
            ),
            175,
          );
          await browser.$('[aria-label="表示と並べ替え"]').click();
          await browser.$('[aria-label="タイル"]').click();
          await browser.$('[aria-label="表示と並べ替え"]').click();
          await browser.waitUntil(
            async () => (await ipc("get_preferences"))?.view === "masonry",
          );
          browser = await restart();
          await browser
            .$('.canvas.masonry[role="listbox"]')
            .waitForDisplayed({ timeout: 15000 });
          assert.equal(
            Number(
              await browser.$('[aria-label="サムネイルサイズ"]').getValue(),
            ),
            175,
          );
          assert.equal((await ipc("get_preferences")).view, "masonry");
          await browser.saveScreenshot(join(run, "preferences-reopened.png"));
        } catch (error) {
          const trace = await browser
            .execute(() => window.__dragTrace ?? [])
            .catch(() => []);
          await writeFile(
            join(run, "drag-events.json"),
            JSON.stringify(trace, null, 2),
          );
          throw error;
        }
      },
    );
  },
);
