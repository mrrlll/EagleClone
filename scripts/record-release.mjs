import { readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const files = ["eagleclone.exe", "eagleclone-collector-host.exe", "browser-extension/manifest.json", "browser-extension/background.js", "browser-extension/popup.js", "browser-extension/options.js", "browser-extension/content.js"];
const artifacts = [];
for (const file of files) {
  const path = resolve(root, "target/release", file);
  const [bytes, info] = await Promise.all([readFile(path), stat(path)]);
  if (file.endsWith(".exe") && ["EAGLECLONE_TEST_DATA_DIR", "EAGLECLONE_TEST_CLIPBOARD_PNG", "EAGLECLONE_TEST_SCREENSHOT_PNG", "EAGLECLONE_TEST_RANGE_DELAY_MS"].some((key) => bytes.includes(Buffer.from(key))))
    throw Error(`${file} contains a test override; require a normal release build`);
  artifacts.push({ file, size: bytes.length, modifiedAt: info.mtime.toISOString(), sha256: createHash("sha256").update(bytes).digest("hex") });
}
const manifest = JSON.parse(await readFile(resolve(root, "target/release/browser-extension/manifest.json"), "utf8"));
const identity = JSON.parse(await readFile(resolve(root, "browser-extension/identity.json"), "utf8"));
const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest().subarray(0, 16);
const id = [...digest].map((byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join("");
if (id !== identity.extensionId) throw Error("Packaged extension ID differs from the allowed native origin");
const result = { verifiedAt: new Date().toISOString(), testDirectoryOverrideStringAbsent: true, extensionId: id, artifacts };
await writeFile(resolve(root, "docs/verification/collector-release.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
