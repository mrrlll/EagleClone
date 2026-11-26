// Last step of `pnpm build:installer`: the bundle step made a setup.exe of the
// current version. Records the commit it was built from for release:publish.
import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  installerPath,
  productVersion,
  writeInstallerRecord,
} from "./release/installer.mjs";
import { currentVersion, installerName } from "./release/version.mjs";

const root = resolve(import.meta.dirname, "..");
const version = await currentVersion(root);
const path = installerPath(root, version);
const [setup, app] = await Promise.all([
  stat(path).catch(() => {
    throw Error(`${installerName(version)} ができていません`);
  }),
  stat(resolve(root, "target/release/eagleclone.exe")),
]);
// A setup.exe left over from an earlier build is older than the app.
if (setup.mtimeMs < app.mtimeMs)
  throw Error(`${installerName(version)} は今回のビルドより古いファイルです`);
const found = productVersion(path);
if (found !== version)
  throw Error(`setup.exe の版が違います: ${found}（${version} のはず）`);
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
await writeInstallerRecord(root, version, {
  commit: git("rev-parse", "HEAD"),
  dirty: git("status", "--porcelain") !== "",
});
console.log(`Installer: ${path}（版 ${version}）`);
