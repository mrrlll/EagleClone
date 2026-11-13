// The image popup in the real app: opening out of the tile without a flash,
// eased zoom, Space on the hovered tile, the right-click menu, and GIF/APNG
// playback on hover in the grid.
import assert from "node:assert/strict";
import { join } from "node:path";
import { fixture, studies, withApp } from "./support/app.mjs";

const popup = ".image-popup";
const popupTitle = (browser) =>
  browser.execute(() => document.querySelector(".image-popup h2")?.textContent);

await withApp(
  "image-popup",
  {
    port: 4513,
    build: async (folder) =>
      new Map([
        ...studies(folder, 12),
        [join(folder, "Animated.gif"), await fixture("hover.gif")],
        [join(folder, "Animated.png"), await fixture("hover.apng")],
      ]),
  },
  async (app) => {
    const { browser, run } = app;
    await app.waitTiles(8);
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await browser.$('[aria-label="タイル"]').click();
    await browser.$('[aria-label="表示と並べ替え"]').click();

    // Every frame for a while: the on-screen width of the popup picture and
    // how opaque the most visible picture is (the thumbnail stand-in counts
    // as opaque). Counting starts at the first frame with a picture.
    const sample = (ms) =>
      browser.execute((ms) => {
        window.__widths = [];
        window.__cover = [];
        window.__sampled = false;
        const begun = performance.now();
        let start = null;
        const tick = () => {
          const now = performance.now();
          const image =
            document.querySelector(".image-popup .full-image[data-loaded]") ||
            document.querySelector(".image-popup-placeholder") ||
            document.querySelector(".image-popup .full-image");
          if (image) {
            start ??= now;
            window.__widths.push(
              Math.round(image.getBoundingClientRect().width),
            );
            window.__cover.push(
              Math.max(
                ...[...document.querySelectorAll(".image-popup-layer img")].map(
                  (img) =>
                    img.classList.contains("image-popup-placeholder")
                      ? 1
                      : Number(getComputedStyle(img).opacity),
                ),
              ),
            );
          }
          if ((start === null || now - start < ms) && now - begun < 5000)
            requestAnimationFrame(tick);
          else window.__sampled = true;
        };
        requestAnimationFrame(tick);
      }, ms);
    const sampled = async () => {
      await browser.waitUntil(() => browser.execute(() => window.__sampled), {
        timeout: 6000,
      });
      return browser.execute(() => ({
        widths: window.__widths,
        cover: window.__cover,
      }));
    };

    const tileWidth = await browser.$(".tile img").getSize("width");
    await sample(1500);
    await browser.$(".tile").doubleClick();
    await browser.$(popup).waitForDisplayed();
    const opening = await sampled();
    const widths = opening.widths;
    const fitted = widths.at(-1);
    assert.ok(
      Math.abs(widths[0] - tileWidth) < fitted * 0.2 && widths[0] < fitted,
      `opens from the tile size: ${widths.join(",")} (tile ${tileWidth})`,
    );
    assert.ok(
      new Set(widths.filter((w) => w > widths[0] && w < fitted)).size >= 3,
      `grows through several frames: ${widths.join(",")}`,
    );
    assert.ok(
      opening.cover.every((c) => c > 0.99),
      `the picture never fades out while the full image replaces the thumbnail: ${opening.cover.join(",")}`,
    );
    await sample(500);
    await browser.$(".image-popup-stage").moveTo();
    await browser.execute(() =>
      document.querySelector(".image-popup-stage").dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -400,
          clientX: innerWidth / 2,
          clientY: innerHeight / 2,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    const zooming = (await sampled()).widths;
    const zoomed = zooming.at(-1);
    assert.ok(zoomed > fitted * 1.5, `wheel zooms in: ${zooming.join(",")}`);
    assert.ok(
      new Set(zooming.filter((w) => w > fitted && w < zoomed)).size >= 2,
      `zoom eases through frames: ${zooming.join(",")}`,
    );
    await browser.keys("Escape");
    await browser.$(popup).waitForExist({ reverse: true });
    app.check(
      "opens out of its tile without a flash, zooms smoothly, Escape closes",
    );

    // Space opens the selected image and Space closes it again.
    await browser.$(".tile").click();
    await browser.keys("Space");
    await browser.$(popup).waitForDisplayed();
    await browser.keys("Space");
    await browser.$(popup).waitForExist({ reverse: true });
    await browser.pause(300); // nothing should reopen it
    assert.equal(await browser.$(popup).isExisting(), false, "stays closed");
    app.check("Space opens the image preview and Space closes it");

    // Space opens the file under the mouse, which is framed, not the selected
    // one…
    const hovered = () => browser.$$(".tile")[2];
    const hoveredName = await hovered().$(".filename").getText();
    await app.hoverUntil(
      hovered,
      async () =>
        (await hovered().$(".picture img").getCSSProperty("outline-color"))
          .parsed.alpha > 0.4,
      "the hovered tile is framed",
    );
    await browser.saveScreenshot(join(run, "hover-tile.png"));
    await browser.keys("Space");
    await browser.$(popup).waitForDisplayed();
    assert.equal(
      await popupTitle(browser),
      hoveredName,
      "opens the hovered file",
    );
    assert.equal(
      await browser.$(".tile.selected .filename").getText(),
      hoveredName,
    );
    await browser.keys("Space");
    await browser.$(popup).waitForExist({ reverse: true });
    // …until the keyboard moves the selection: then Space opens what it
    // reached.
    await hovered().click();
    await browser.keys("ArrowRight");
    const keyed = await browser.$(".tile.selected .filename").getText();
    assert.notEqual(keyed, hoveredName);
    await browser.keys("Space");
    await browser.$(popup).waitForDisplayed();
    assert.equal(
      await popupTitle(browser),
      keyed,
      "after arrow keys, Space opens the keyboard selection",
    );
    await browser.keys("Escape");
    await browser.$(popup).waitForExist({ reverse: true });
    app.check(
      "Space opens the hovered file; after arrow keys, the keyboard selection; hovered tile is framed",
    );

    // Clicking a row in the sidebar leaves the keyboard on the file list.
    await browser.$(".sidebar-views button").click();
    assert.equal(
      await browser.execute(
        () => !!document.activeElement?.closest(".sidebar"),
      ),
      false,
      "the sidebar does not keep the focus",
    );
    const second = () => browser.$$(".tile")[1];
    const secondName = await second().$(".filename").getText();
    await app.hoverUntil(
      second,
      () => browser.execute(() => !!document.querySelector(".tile:hover")),
      "the tile is hovered",
    );
    await browser.keys("Space");
    await browser.$(popup).waitForDisplayed();
    assert.equal(await popupTitle(browser), secondName);
    await browser.keys("Escape");
    await browser.$(popup).waitForExist({ reverse: true });
    app.check("after clicking the sidebar, Space opens the hovered file");

    // Right-click menu and click-to-close; no toolbar over the picture.
    await browser.$(".tile").doubleClick();
    const preview = await browser.$(popup);
    await preview.waitForDisplayed();
    await browser.waitUntil(() =>
      browser.execute(() => {
        const img = document.querySelector(".image-popup .full-image");
        return !!img && img.complete && img.naturalWidth > 0;
      }),
    );
    assert.equal(await preview.$(".image-toolbar").isExisting(), false);
    const stage = () => preview.$(".image-popup-stage");
    const scaleBefore = Number(await stage().getAttribute("data-scale"));
    await browser.performActions([
      {
        type: "wheel",
        id: "image-zoom",
        actions: [
          {
            type: "scroll",
            x: 700,
            y: 400,
            deltaX: 0,
            deltaY: -200,
            duration: 100,
          },
        ],
      },
    ]);
    await browser.releaseActions();
    await browser.waitUntil(
      async () =>
        Number(await stage().getAttribute("data-scale")) > scaleBefore,
    );
    await stage().click({ button: "right" });
    await browser.$(".image-context-menu").waitForDisplayed();
    await browser.$(".image-context-menu").$("button*=画面に合わせる").click();
    await browser.$(".image-context-menu").waitForExist({ reverse: true });
    await browser.saveScreenshot(join(run, "image-popup.png"));
    await stage().click();
    await preview.waitForExist({ reverse: true });
    app.check(
      "image-only popup, wheel zoom, right-click actions and click-to-close",
    );

    // Animated GIF/APNG play on hover, stop on leave and restart on re-entry.
    const picture = () => browser.$(".tile .picture");
    const playing = () =>
      browser.$('.hover-animation[data-loaded="true"]').isDisplayed();
    for (const name of ["Animated.gif", "Animated.png"]) {
      await app.search(name);
      await browser.waitUntil(
        async () =>
          (await browser.$$(".tile")).length === 1 &&
          (await browser.$(".tile .filename").getText()) === name,
      );
      await app.hoverUntil(picture, playing, `${name} plays on hover`);
      const first = await browser.$(".hover-animation").getAttribute("src");
      await browser.saveScreenshot(
        join(run, name.endsWith(".gif") ? "gif-hover.png" : "apng-hover.png"),
      );
      await browser.$(".library-header").moveTo();
      await browser.$(".hover-animation").waitForExist({ reverse: true });
      await app.hoverUntil(picture, playing, `${name} plays again`);
      assert.notEqual(
        await browser.$(".hover-animation").getAttribute("src"),
        first,
      );
    }
    await app.clearSearch();
    await app.waitTiles(8);
    app.check(
      "GIF/APNG hover load, stop on leave and fresh playback URL on re-entry",
    );
  },
);
