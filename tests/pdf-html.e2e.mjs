import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { remote } from "webdriverio";
import { root, waitForDriver, withApp } from "./support/app.mjs";
import { paragraphPages, paragraphPdf } from "./support/paragraph-pdf.mjs";
import { ports } from "./support/ports.mjs";

const pages = paragraphPages();
const literal = "<script>test</script> & sample";
pages.push(
  {
    lines: [],
    paragraphs: [],
    graphics:
      "q 140 0 0 140 30 390 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID 2080E0> EI Q",
  },
  {
    lines: [{ font: "H", x: 40, y: 520, size: 15, text: literal }],
    paragraphs: [literal],
  },
);
const boundary = pages.length;
for (const letters of [
  ["あ", "い"],
  ["う", "え"],
]) {
  const lines = letters.map((letter, i) => ({
    font: "J",
    x: 40,
    y: 520 - i * 14,
    size: 10,
    text: letter.repeat(20),
  }));
  pages.push({ lines, paragraphs: [lines.map(({ text }) => text).join("")] });
}
const expectedCopy = [
  ...pages.slice(0, boundary).flatMap((page) => page.paragraphs),
  pages
    .slice(boundary)
    .map((page) => page.paragraphs[0])
    .join(""),
].join("\n");

await withApp(
  "pdf-html",
  {
    env: { EAGLECLONE_TEST_PDF_HTML: "1", EAGLECLONE_TEST_PDF_HTML_JOBS: "2" },
    build: (folder) =>
      new Map([[join(folder, "段落 & 記号.pdf"), paragraphPdf(pages)]]),
  },
  async ({ browser, waitTiles, data, run, check, restart }) => {
    await waitTiles(1);
    await browser.$(".tile").doubleClick();
    let menu = browser.$('[aria-label="PDFの表示と操作"]');
    const modeButton = (label) => browser.$(`button=${label}`);
    const expectMode = async (label) => {
      const button = modeButton(label);
      await button.waitForEnabled();
      await browser.waitUntil(
        async () => (await button.getAttribute("aria-pressed")) === "true",
        { timeoutMsg: `Expected HTML export mode: ${label}` },
      );
    };
    const start = async () => {
      await menu.click();
      const button = browser.$("button=HTMLでエクスポート");
      await button.waitForEnabled();
      await button.click();
    };
    const name = "export.html";
    const path = join(data, name);
    const exportNotice = (dismiss = false) =>
      browser.execute(
        (name, dismiss) => {
          const notices = [...document.querySelectorAll(".toast")].filter(
            (toast) => {
              const title = toast.querySelector(":scope > span")?.textContent;
              return (
                (toast.dataset.kind === "success" &&
                  title === `${name} を保存しました`) ||
                (toast.dataset.kind === "error" &&
                  title === "HTMLを書き出せませんでした")
              );
            },
          );
          if (dismiss) {
            for (const toast of notices)
              toast.querySelector('button[aria-label="通知を閉じる"]').click();
            return null;
          }
          const notice = notices.at(-1);
          return notice
            ? {
                kind: notice.dataset.kind,
                detail: notice.querySelector("details > p")?.textContent,
              }
            : null;
        },
        name,
        dismiss,
      );
    const saveHtml = async (afterStart = async () => {}) => {
      await exportNotice(true);
      await browser.waitUntil(async () => !(await exportNotice()), {
        timeoutMsg: "Previous HTML export notifications did not clear",
      });
      await start();
      await afterStart();
      const result = await browser.waitUntil(() => exportNotice(), {
        timeout: 30000,
        timeoutMsg: "No completion notification for the HTML export",
      });
      assert.equal(
        result.kind,
        "success",
        result.detail ?? "HTMLを書き出せませんでした",
      );
      // On Windows an open read handle can prevent replacement of this file.
      const html = await readFile(path, "utf8");
      assert.ok(html.endsWith("</html>"), "The saved HTML is incomplete");
      return html;
    };
    await writeFile(path, "original");
    await menu.click();
    await expectMode("容量優先");
    await browser.saveScreenshot(join(run, "export-mode-default.png"));
    await menu.click();
    // Hold the first page write, after the user has a chance to cancel.
    await browser.execute(() => {
      const fetch = window.fetch;
      let count = 0;
      window.fetch = async (url, options) => {
        if (
          typeof url === "string" &&
          url.endsWith("/append_pdf_html") &&
          ++count === 2
        ) {
          window.fetch = fetch;
          await new Promise((resolve) => {
            window.resumeWrite = resolve;
          });
        }
        return fetch(url, options);
      };
    });
    await start();
    await browser.waitUntil(() => browser.execute(() => !!window.resumeWrite), {
      timeout: 20000,
    });
    await browser.$(".pdf-export-progress button").click();
    await browser.$(".pdf-export-progress").waitForExist({ reverse: true });
    assert.deepEqual(await temporaryExports(data), []);
    await browser.execute(() => window.resumeWrite());
    assert.equal(await readFile(path, "utf8"), "original");
    check("取消時に既存の保存先を保持");
    const holdFirstImage = () =>
      browser.execute(() => {
        const fetch = window.fetch;
        window.pdfImageOrder = [];
        window.pdfReservePages = [];
        window.fetch = async (url, options) => {
          if (String(url).endsWith("/reserve_pdf_html_page")) {
            window.pdfReservePages.push(JSON.parse(options.body).page);
          }
          const response = await fetch(url, options);
          const headers = new Headers(options.headers);
          if (
            String(url).endsWith("/append_pdf_html_image") &&
            headers.get("x-pdf-image") === "compact"
          ) {
            const page = Number(headers.get("x-pdf-page"));
            if (page === 1) {
              await new Promise((resolve) => {
                window.releasePdfImage = () => {
                  window.fetch = fetch;
                  delete window.releasePdfImage;
                  resolve();
                };
              });
            }
            window.pdfImageOrder.push(page);
          }
          return response;
        };
      });
    const waitForSecondImage = () =>
      browser.waitUntil(
        () =>
          browser.execute(
            () =>
              !!window.releasePdfImage &&
              window.pdfImageOrder[0] === 2 &&
              window.pdfReservePages.includes(3),
          ),
        {
          timeout: 20000,
          timeoutMsg: "Page 2 ready and page 3 waiting for a slot",
        },
      );
    await holdFirstImage();
    await start();
    await waitForSecondImage();
    await browser.$(".pdf-export-progress button").click();
    await browser.$(".pdf-export-progress").waitForExist({ reverse: true });
    await browser.execute(() => window.releasePdfImage());
    assert.deepEqual(await temporaryExports(data), []);
    assert.equal(await readFile(path, "utf8"), "original");
    check(
      "先頭画像待ち、完了済み画像、予約待ちをまとめて取り消して既存ファイルを保持",
    );
    await holdFirstImage();
    const html = await saveHtml(async () => {
      try {
        await waitForSecondImage();
        assert.equal(await readFile(path, "utf8"), "original");
      } finally {
        await browser.execute(() => window.releasePdfImage?.());
      }
    });
    assert.deepEqual(
      [...html.matchAll(/<article aria-label="(\d+)ページ">/g)].map((row) =>
        Number(row[1]),
      ),
      pages.map((_, index) => index + 1),
    );
    check("後続画像が先に完了してもページ順を保持して保存");
    await writeFile(join(run, "sample.html"), html);
    assert.equal(html.match(/<script>/g)?.length, 2);
    assert.ok(html.includes("&lt;") && html.includes("&gt;"));
    assert.ok(!html.includes(data));
    assert.equal(
      html.match(/data:image\/(?:webp|png);base64,/g)?.length,
      pages.length,
    );
    assert.ok(html.includes("data:image/webp;base64,"));
    check("全ページの画像と本文を単一のHTMLに保存");
    // Open the exported file in a separate browser without the app or its CSS.
    const port = ports.pdfHtmlEdge;
    const driver = spawn(
      join(root, "target/webdriver/msedgedriver.exe"),
      [`--port=${port}`],
      { windowsHide: true, stdio: "ignore" },
    );
    let edge;
    try {
      await waitForDriver(port);
      edge = await remote({
        hostname: "127.0.0.1",
        port,
        logLevel: "error",
        connectionRetryCount: 0,
        capabilities: {
          browserName: "MicrosoftEdge",
          "ms:edgeOptions": {
            args: [
              "--headless=new",
              "--window-size=1050,1020",
              "--no-first-run",
              "--disable-background-networking",
            ],
          },
        },
      });
      await edge.url(pathToFileURL(path).href);
      assert.ok(
        await edge.executeAsync((done) => {
          Promise.all(
            [...document.images].map((img) => {
              img.loading = "eager";
              return img.decode();
            }),
          ).then(
            () => done(true),
            () => done(false),
          );
        }),
      );
      assert.equal(
        await edge.execute(() =>
          [...document.images].every(
            (i) => i.naturalWidth === 1120 && i.naturalHeight === 1600,
          ),
        ),
        true,
      );
      const color = await edge.execute(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d");
        context.drawImage(document.images[6], 160, 280, 1, 1, 0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      });
      assert.deepEqual(color, [32, 128, 224, 255]);
      check("画像のみのページに埋め込まれた画像をブラウザーで表示");
      const copy = async () => {
        await edge.keys(["Control", "c"]);
        await edge.execute(() => {
          const input = document.createElement("textarea");
          document.body.append(input);
          input.style.position = "fixed";
          input.style.inset = "0 auto auto 0";
          input.focus({ preventScroll: true });
        });
        await edge.keys(["Control", "v"]);
        return edge.execute(() => {
          const input = document.querySelector("textarea");
          const value = input.value;
          input.remove();
          return value;
        });
      };
      await edge.keys(["Control", "a"]);
      assert.equal(await copy(), expectedCopy);
      for (const [i, page] of pages.entries()) {
        const selected = await edge.execute((i) => {
          const section = document.querySelectorAll("section")[i];
          const range = new Range();
          range.selectNodeContents(section);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return selection.toString().trim();
        }, i);
        assert.equal(
          selected,
          page.paragraphs.join("\n"),
          `paragraphs on page ${i + 1}`,
        );
        if (selected)
          assert.equal(
            (await copy()).trim(),
            selected,
            `paste on page ${i + 1}`,
          );
      }
      check(
        "横書き、段組み、英文、タグ、縦書き、約物、空ページ、記号のCtrl+CとCtrl+V",
      );
      await edge.execute(() => {
        scrollTo(0, 0);
        getSelection().removeAllRanges();
      });
      const box = await edge.execute(() => {
        const r = document.querySelector("section").getBoundingClientRect();
        return { x: r.left, y: r.top };
      });
      const at = (x, y) => ({
        x: Math.round(box.x + (x * 4) / 3),
        y: Math.round(box.y + ((600 - y) * 4) / 3),
      });
      // Release one and five CSS pixels beyond the measured end of the line.
      const line = await edge.execute(() => {
        const run = [
          ...document.querySelectorAll(
            "section:first-of-type span[data-angle]",
          ),
        ].find((span) => span.textContent.startsWith("霧の深い朝"));
        const box = run.getBoundingClientRect();
        return {
          left: box.left,
          right: box.right,
          y: Math.round(box.top + box.height / 2),
        };
      });
      for (const delta of [-2, 1, 5]) {
        await edge.execute(() => getSelection().removeAllRanges());
        await edge
          .action("pointer")
          .move({ x: Math.ceil(line.left + 1), y: line.y })
          .down()
          .move({ x: Math.ceil(line.right + delta), y: line.y, duration: 300 })
          .up()
          .perform();
        await edge.waitUntil(
          () => edge.execute(() => getSelection().toString().length === 29),
          { timeoutMsg: `29 characters selected at the line end (${delta}px)` },
        );
        assert.equal(await copy(), pages[0].paragraphs[1].slice(0, 29));
      }
      check("Edgeで行末のすぐ外までドラッグして29文字をコピー");
      await edge.execute(() => getSelection().removeAllRanges());

      // Drag from the first line of the first paragraph to its second line.
      await edge
        .action("pointer")
        .move(at(43, 528))
        .down()
        .move({ ...at(89, 508), duration: 300 })
        .up()
        .perform();
      await edge.saveScreenshot(join(run, "export-selection.png"));
      const copied = await copy();
      assert.ok(
        copied.length > 30 && pages[0].paragraphs[1].includes(copied),
        JSON.stringify(copied),
      );
      box.y = await edge.execute(() => {
        const section = document.querySelectorAll("section")[4];
        section.scrollIntoView();
        getSelection().removeAllRanges();
        return section.getBoundingClientRect().top;
      });
      await edge
        .action("pointer")
        .move(at(380, 544))
        .down()
        .move({ ...at(360, 467), duration: 300 })
        .up()
        .perform();
      await edge.saveScreenshot(join(run, "export-vertical.png"));
      const vertical = await copy();
      assert.ok(
        vertical.length > 20 &&
          vertical.length < 36 &&
          pages[4].paragraphs[0].includes(vertical),
        JSON.stringify(vertical),
      );
      check(
        "見えている文字をドラッグし、折り返しを含む部分選択を改行なしで貼り付け",
      );
      const rotatedSize = "width:800px;aspect-ratio:800/560";
      const originalSize = "width:560px;aspect-ratio:560/800";
      for (const size of [rotatedSize, originalSize, rotatedSize]) {
        await menu.click();
        await browser.$("button=右に回転").click();
        const rotated = await saveHtml();
        assert.ok(
          rotated.includes(size),
          `Expected saved page geometry: ${size}`,
        );
      }
      await edge.refresh();
      await edge.execute(() => window.scrollTo(0, 0));
      await edge.waitUntil(() =>
        edge.execute(() => document.images[0]?.naturalWidth === 1600),
      );
      await edge.keys(["Control", "a"]);
      assert.equal(await copy(), expectedCopy);
      check("回転後の再出力もページ寸法と全文のコピー順を保持");
      const noScript = join(run, "native-selection.html");
      await writeFile(
        noScript,
        html.replace(/script-src [^;]+/, "script-src 'none'"),
      );
      for (const file of [join(run, "sample.html"), noScript]) {
        await edge.url(pathToFileURL(file).href);
        const english = await edge.execute(() => {
          const section = document.querySelectorAll("section")[2];
          section.scrollIntoView();
          const { x, y } = section.getBoundingClientRect();
          return { x, y };
        });
        for (const [x, expected] of [
          [54, "investigators"],
          [78, "investigators"],
          [94, "investigators"],
          [125, "walked"],
          [233, "harbour"],
        ]) {
          await edge.execute(() => getSelection().removeAllRanges());
          await edge
            .action("pointer")
            .move({
              x: Math.round(english.x + (x * 4) / 3),
              y: Math.round(english.y + 48),
            })
            .down()
            .up()
            .down()
            .up()
            .perform();
          assert.equal(
            await edge.execute(() => getSelection().toString().trim()),
            expected,
          );
          assert.equal((await copy()).trim(), expected);
        }
      }
      check(
        "Edgeで固定スクリプトの有無にかかわらず英単語全体を選択して貼り付け",
      );
    } finally {
      await edge?.deleteSession().catch(() => {});
      driver.kill();
    }
    await menu.click();
    await modeButton("書き出し速度優先").click();
    await expectMode("書き出し速度優先");
    await browser.saveScreenshot(join(run, "export-mode-fast.png"));
    await menu.click();
    const fast = await saveHtml();
    assert.equal(fast.match(/data:image\/png;base64,/g)?.length, pages.length);
    await writeFile(join(run, "sample-fast.html"), fast);
    browser = await restart();
    await waitTiles(1);
    await browser.$(".tile").doubleClick();
    menu = browser.$('[aria-label="PDFの表示と操作"]');
    await menu.click();
    await expectMode("書き出し速度優先");
    await menu.click();
    assert.equal(
      (await saveHtml()).match(/data:image\/png;base64,/g)?.length,
      pages.length,
    );
    check(
      "容量優先が初期値で、書き出し速度優先に切り替えると再起動後もPNGで上書き",
    );
    // Opt in with an absolute Python executable with Playwright and Firefox installed.
    if (process.env.EAGLECLONE_TEST_FIREFOX_PYTHON) {
      const result = execFileSync(
        process.env.EAGLECLONE_TEST_FIREFOX_PYTHON,
        [
          join(root, "tests/support/pdf-html-firefox.py"),
          join(run, "sample.html"),
        ],
        { input: JSON.stringify({ expectedCopy }), encoding: "utf8" },
      );
      check(result.trim());
    } else {
      console.log(
        "Firefox clipboard test disabled. Set EAGLECLONE_TEST_FIREFOX_PYTHON to enable it.",
      );
    }
  },
);

async function temporaryExports(data) {
  return (await readdir(data)).filter((name) => name.startsWith(".tmp"));
}
