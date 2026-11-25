import { withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

await withApp(
  "font-audio",
  { register: false },
  async ({ browser, run, ipc, check }) => {
    const sources = join(run, "Sources");
    await mkdir(sources);
    await copyFile("C:/Windows/Fonts/arial.ttf", join(sources, "Studio.ttf"));
    const wav = Buffer.alloc(44 + 8000 * 2 * 60);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    await writeFile(join(sources, "02 Study.wav"), wav);
    function crc(bytes) {
      let n = 0xffffffff;
      for (const b of bytes) {
        n ^= b;
        for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
      }
      return (n ^ 0xffffffff) >>> 0;
    }
    function chunk(type, data) {
      const name = Buffer.from(type),
        bytes = Buffer.alloc(data.length + 12);
      bytes.writeUInt32BE(data.length);
      name.copy(bytes, 4);
      data.copy(bytes, 8);
      bytes.writeUInt32BE(crc(Buffer.concat([name, data])), data.length + 8);
      return bytes;
    }
    const raw = Buffer.alloc(256 * (1 + 256 * 3));
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const p = y * (1 + 256 * 3) + 1 + x * 3;
        const circle = (x - 148) ** 2 + (y - 103) ** 2 < 65 ** 2;
        const color = circle
          ? [210, 167, 121]
          : y > 190 - x * 0.18
            ? [104, 129, 130]
            : [49, 80, 94];
        raw[p] = color[0];
        raw[p + 1] = color[1];
        raw[p + 2] = color[2];
      }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(256);
    ihdr.writeUInt32BE(256, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const artwork = join(run, "Artwork.png");
    await writeFile(
      artwork,
      Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", ihdr),
        chunk("IDAT", deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
      ]),
    );
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-i",
        join(sources, "02 Study.wav"),
        "-i",
        artwork,
        "-map",
        "0:a",
        "-map",
        "1:v",
        "-c:a",
        "libmp3lame",
        "-c:v",
        "png",
        "-disposition:v",
        "attached_pic",
        "-metadata",
        "title=Evening study",
        "-metadata",
        "artist=EagleClone Studio",
        "-metadata",
        "album=Material studies",
        "-id3v2_version",
        "3",
        join(sources, "01 Evening.mp3"),
      ],
      { windowsHide: true },
    );
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-i",
        join(sources, "02 Study.wav"),
        "-c:a",
        "pcm_s16be",
        join(sources, "03 Archive.aiff"),
      ],
      { windowsHide: true },
    );
    const originals = new Map(
      await Promise.all(
        ["Studio.ttf", "01 Evening.mp3", "02 Study.wav", "03 Archive.aiff"].map(
          async (name) => [name, await readFile(join(sources, name))],
        ),
      ),
    );

    const job = await ipc("register_sources", { paths: [sources] });
    await browser.waitUntil(
      async () => {
        const state = (await ipc("list_jobs")).find((j) => j.id === job);
        return state && ["completed", "failed"].includes(state.state);
      },
      { timeout: 60000 },
    );
    assert.equal(
      (await ipc("list_jobs")).find((j) => j.id === job).failure_count,
      0,
    );
    const assets = (
      await ipc("query_assets", { text: "", offset: 0, source: null })
    ).items;
    assert.equal(assets.length, 4);
    const font = assets.find((a) => a.kind === "font"),
      mp3 = assets.find((a) => a.path.endsWith(".mp3")),
      aiff = assets.find((a) => a.path.endsWith(".aiff"));
    assert.ok(font.thumbnail && mp3.thumbnail);
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 4,
    );
    await browser.setWindowSize(1440, 900);
    const inspect = async (id, expected) => {
      const tile = await browser.$(`[data-asset-id="${id}"]`);
      await tile.click();
      await browser.waitUntil(
        async () => (await tile.getAttribute("aria-selected")) === "true",
      );
      const details = browser.$(".inspector-format-details");
      await details.waitForDisplayed();
      // The inspector keeps the section open when the selected file changes.
      if ((await details.getAttribute("open")) === null)
        await details.$("summary").click();
      await browser.waitUntil(
        async () => {
          const info = await details.getText();
          return expected.every((value) => info.includes(value));
        },
        {
          timeoutMsg: `Inspector did not show ${expected.join(", ")} for ${id}`,
        },
      );
      assert.match(await browser.$(".metadata-editor").getText(), /更新日/);
      assert.equal(await browser.$(".inspector-palette").isExisting(), false);
    };
    await inspect(font.id, ["ファミリー", "グリフ数"]);
    await inspect(mp3.id, [
      "Evening study",
      "EagleClone Studio",
      "サンプルレート",
      "コーデック",
    ]);
    check(
      "inspector shows font and sound details, modification time and no icon palette",
    );
    await browser.$(`[data-asset-id="${mp3.id}"]`).doubleClick();
    await browser.$(".audio-player").waitForDisplayed();
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const a = document.querySelector(".audio-player audio");
          return a && !a.paused && a.currentTime > 0.2;
        }),
      { timeout: 30000 },
    );
    assert.ok(
      (await browser.$(".audio-track").getText()).includes("Evening study"),
    );
    assert.ok(
      (await browser.$(".audio-track").getText()).includes("EagleClone Studio"),
    );
    await browser.$('[aria-label="一時停止"]').click();
    assert.equal(
      await browser.execute(
        () => document.querySelector(".audio-player audio").paused,
      ),
      true,
    );
    await browser.$('[aria-label="音声の再生位置"]').click();
    await browser.$('[aria-label="再生"]').click();
    await browser.waitUntil(() =>
      browser.execute(
        () => !document.querySelector(".audio-player audio").paused,
      ),
    );
    await browser.saveScreenshot(join(run, "audio-player.png"));
    check(
      "embedded artwork and metadata, native MP3 autoplay, pause/resume and seek",
    );
    await browser.$(`[data-asset-id="${font.id}"]`).doubleClick();
    await browser.$(".font-reader").waitForDisplayed();
    await browser
      .$('.font-status[data-ready="true"]')
      .waitForExist({ timeout: 30000 });
    await browser
      .$('[aria-label="フォントの試し打ち"]')
      .setValue("Material studies 012345");
    assert.equal(
      await browser.execute(
        () => document.querySelector(".audio-player audio").paused,
      ),
      false,
    );
    await browser.$("button=サイズ比較").click();
    await browser.$(".font-waterfall-row").waitForDisplayed();
    await browser.$("button=文字一覧").click();
    assert.ok((await browser.$$(".font-glyph-grid button")).length > 50);
    await browser.saveScreenshot(join(run, "font-reader.png"));
    await browser.$("button=情報").click();
    assert.ok(
      (await browser.$(".font-information").getText()).includes("Arial"),
    );
    await browser.keys("Escape");
    await browser.$(".font-reader").waitForExist({ reverse: true });
    await browser.$(".sidebar-views .nav-row").click();
    assert.equal(
      await browser.execute(
        () => document.querySelector(".audio-player audio").paused,
      ),
      false,
    );
    check(
      "font specimen thumbnail, binary FontFace loading, typing, waterfall, covered glyphs and metadata; audio stays active while browsing",
    );
    await browser.$(`[data-asset-id="${aiff.id}"]`).doubleClick();
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const a = document.querySelector(".audio-player audio");
          return a && !a.paused && a.currentTime > 0.1;
        }),
      { timeout: 30000 },
    );
    assert.equal(
      (await ipc("preview_info", { id: aiff.id, animate: false, page: 0 }))
        .kind,
      "audio",
    );
    await browser.$('[aria-label="プレイヤーを閉じる"]').click();
    await browser.$(".audio-player").waitForExist({ reverse: true });
    assert.equal(
      await browser.execute(() => document.querySelectorAll("audio").length),
      0,
    );
    for (const [name, bytes] of originals)
      assert.deepEqual(await readFile(join(sources, name)), bytes);
    assert.deepEqual(
      await browser.$$("[role=alert]").map((e) => e.getText()),
      [],
    );
    check(
      "AIFF playback through bounded WAV cache; close stops player; all originals unchanged",
    );
  },
);
