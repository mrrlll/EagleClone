import assert from "node:assert/strict";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";

/** A mono 16-bit WAV of a soft tone. */
function wav(seconds, frequency) {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    bytes.writeInt16LE(
      Math.round(2000 * Math.sin((2 * Math.PI * frequency * i) / rate)),
      44 + i * 2,
    );
  return bytes;
}

await withApp(
  "audio-player",
  {
    port: 4593,
    build: (folder) =>
      new Map([
        [join(folder, "01 Long A.wav"), wav(40, 220)],
        [join(folder, "02 Long B.wav"), wav(40, 330)],
        [join(folder, "03 Short C.wav"), wav(0.6, 440)],
        [join(folder, "04 Short D.wav"), wav(0.6, 550)],
      ]),
  },
  async (app) => {
    let { browser } = app;
    await browser.setWindowSize(1280, 860);
    await app.waitTiles(4);
    const assets = (
      await app.ipc("query_assets", { text: "", offset: 0, source: null })
    ).items;
    const id = (name) => assets.find((a) => a.name.startsWith(name)).id;
    const tile = (name) => browser.$(`[data-asset-id="${id(name)}"]`);
    const state = () =>
      browser.execute(() => {
        const a = document.querySelector(".audio-player audio");
        return a
          ? {
              paused: a.paused,
              t: a.currentTime,
              volume: a.volume,
              muted: a.muted,
              loop: a.loop,
              title: document.querySelector(".audio-title")?.textContent,
            }
          : null;
      });
    const until = (test, timeoutMsg, timeout = 15000) =>
      browser.waitUntil(async () => test(await state()), {
        timeout,
        interval: 100,
        timeoutMsg,
      });
    const press = (...keys) => browser.keys(keys);

    // Space starts the file under the mouse; Space again pauses, and the
    // third Space goes on from the same place (it used to start over).
    await tile("01").click();
    await press(" ");
    await until(
      (s) => s && !s.paused && s.t > 1.2,
      "Space did not start the sound",
    );
    await press(" ");
    await until((s) => s.paused, "a second Space did not pause");
    const pausedAt = (await state()).t;
    await press(" ");
    await until((s) => !s.paused, "a third Space did not resume");
    assert.ok(
      (await state()).t >= pausedAt - 0.05,
      "resuming did not start over",
    );
    app.check(
      "Space on the sounding file pauses and resumes from the same place",
    );

    // The tile shows that it is sounding.
    assert.equal(await tile("01").getAttribute("data-audio"), "playing");
    assert.equal(await tile("02").getAttribute("data-audio"), null);
    await tile("01").$(".audio-now").waitForExist();
    app.check("The sounding tile carries the playing mark");

    // K, J / L and Shift+M from the list.
    await press("k");
    await until((s) => s.paused, "K did not pause");
    assert.equal(await tile("01").getAttribute("data-audio"), "paused");
    let before = (await state()).t;
    await press("l");
    await until((s) => s.t >= before + 4.5, "L did not seek forward 5 s");
    before = (await state()).t;
    await press("j");
    await until(
      (s) => s.t <= before - 4.5 && s.t >= before - 5.5,
      "J did not seek back 5 s",
    );
    await press("k");
    await until((s) => !s.paused, "K did not resume");
    await press("Shift", "M");
    await until((s) => s.muted, "Shift+M did not mute");
    await browser.$('[aria-label="ミュートを解除"]').waitForExist();
    await press("Shift", "M");
    await until((s) => !s.muted, "Shift+M did not unmute");
    app.check("K pauses and resumes, J / L seek 5 s, Shift+M mutes");

    // The seek bar: 1 s per arrow, 10 s per page, Home and End.
    await press("k");
    await until((s) => s.paused, "K did not pause before the seek bar");
    const seek = await browser.$('[aria-label="音声の再生位置"]');
    await browser.execute((e) => e.focus(), seek);
    await press("Home");
    await until((s) => s.t < 0.5, "Home did not go to the start");
    await press("PageUp");
    await until((s) => Math.abs(s.t - 10) < 0.5, "PageUp did not add 10 s");
    await press("ArrowRight");
    await until((s) => Math.abs(s.t - 11) < 0.5, "→ did not add 1 s");
    await press("PageDown");
    await until((s) => Math.abs(s.t - 1) < 0.5, "PageDown did not go back");
    assert.match(await seek.getAttribute("aria-valuetext"), /^1 秒 \/ 40 秒$/);
    app.check("The seek bar moves 1 s per arrow and 10 s per page");

    // Volume and repeat are kept from file to file.
    const volume = await browser.$('[aria-label="音声の音量"]');
    await browser.execute((e) => e.focus(), volume);
    for (let n = 0; n < 4; n++) await press("ArrowLeft");
    await until(
      (s) => Math.abs(s.volume - 0.6) < 0.01,
      "the volume did not go down",
    );
    const repeat = () => browser.$('[aria-label="リピート"]');
    await repeat().click();
    await repeat().click();
    assert.equal(await repeat().getAttribute("title"), "リピート：1曲");
    await until((s) => s.loop, "repeat one did not loop");
    await tile("01").click();
    await press("Shift", "L");
    await until(
      (s) => s.title?.startsWith("02") && !s.paused,
      "Shift+L did not go to the next sound",
    );
    const next = await state();
    assert.equal(next.loop, true, "repeat stays on for the next file");
    assert.ok(Math.abs(next.volume - 0.6) < 0.01, "the volume stays");
    await press("Shift", "J");
    await until((s) => s.title?.startsWith("01"), "Shift+J did not go back");
    await repeat().click();
    await until((s) => !s.loop, "repeat did not turn off");
    app.check(
      "Shift+J / Shift+L change the sound; repeat and volume carry over",
    );

    // Escape stops a sound started with Space.
    await tile("02").click();
    await press(" ");
    await until(
      (s) => s.title?.startsWith("02") && !s.paused,
      "Space did not start the second sound",
    );
    await press("Escape");
    await until((s) => s.paused, "Escape did not stop the quick listen");
    // A sound started by double-click is not a quick listen.
    await tile("01").doubleClick();
    await until(
      (s) => s.title?.startsWith("01") && !s.paused,
      "double-click did not start the first sound",
    );
    await press("Escape");
    await browser.pause(500);
    assert.equal((await state()).paused, false, "Escape left it playing");
    app.check(
      "Escape stops a sound started with Space, not one started by double-click",
    );

    // The seek bar shows the waveform; a click on it goes to that point.
    const seekBox = browser.$(".audio-seek[data-waveform]");
    await seekBox.waitForExist({ timeoutMsg: "no waveform in the player" });
    assert.ok(
      (await seekBox.$(".audio-waveform path").getAttribute("d")).length > 100,
    );
    const { width } = await seekBox.getSize();
    await seekBox.moveTo({ xOffset: Math.round(width * 0.25) });
    await browser.$(".audio-hover").waitForDisplayed();
    await seekBox.click({ x: Math.round(width * 0.25) });
    await until(
      (s) => Math.abs(s.t - 30) < 1.5,
      "clicking three quarters along the waveform did not go to 0:30",
    );
    app.check("The player's waveform seeks to the clicked point");

    // Back to the list: the title selects the sounding file.
    await tile("04").click();
    assert.equal(await tile("01").getAttribute("aria-selected"), "false");
    await browser.$(".audio-title").click();
    await browser.waitUntil(
      async () => (await tile("01").getAttribute("aria-selected")) === "true",
      { timeoutMsg: "the title did not select the sounding file" },
    );
    app.check("The player's title selects its file in the list");

    // Short sounds stop at their end by default; continuous play goes on.
    await tile("03").doubleClick();
    await until(
      (s) => s.title?.startsWith("03") && s.paused && s.t > 0.4,
      "the short sound did not play to its end",
    );
    await browser.pause(800);
    assert.ok((await state()).title.startsWith("03"), "it stayed on the file");
    const continuous = () => browser.$('[aria-label="連続再生"]');
    assert.equal(await continuous().getAttribute("aria-pressed"), "false");
    await continuous().click();
    await tile("03").doubleClick();
    await until(
      (s) => s.title?.startsWith("04"),
      "continuous play did not go on to the next sound",
    );
    app.check(
      "Short sounds stop at the end; continuous play moves to the next",
    );

    // The settings' shortcut list names the player's keys.
    await press("Control", ",");
    const dialog = browser.$(".settings-dialog");
    await dialog.waitForDisplayed();
    await dialog.$(".//button[contains(., 'ショートカット')]").click();
    await browser.waitUntil(async () =>
      (await dialog.getText()).includes("5 秒戻る／進む"),
    );
    assert.match(await dialog.getText(), /Shift \+ M/);
    await press("Escape");
    await dialog.waitForExist({ reverse: true });
    app.check("The shortcut list has the audio keys");

    // Volume and continuous play survive a restart.
    browser = await app.restart();
    await app.waitTiles(4);
    await tile("01").doubleClick();
    await until((s) => s && !s.paused, "the sound did not start again", 30000);
    const restarted = await state();
    assert.ok(Math.abs(restarted.volume - 0.6) < 0.01, "volume after restart");
    assert.equal(restarted.muted, false);
    assert.equal(
      await browser.$('[aria-label="連続再生"]').getAttribute("aria-pressed"),
      "true",
    );
    await browser.$('[aria-label="プレイヤーを閉じる"]').click();
    await browser.$(".audio-player").waitForExist({ reverse: true });
    assert.equal(await tile("01").getAttribute("data-audio"), null);
    app.check("Volume and continuous play are kept across a restart");
  },
);
