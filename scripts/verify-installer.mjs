// The end of `pnpm build:installer`. With --clean, before bundling: removes an
// earlier setup.exe of this version, so it cannot pass for the new one. Without
// it, after bundling: checks the new setup.exe's version and records the commit
// it was built from for release:publish.
import { execFileSync } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  installerPath,
  productVersion,
  recordPath,
  writeInstallerRecord,
} from "./release/installer.mjs";
import { currentVersion, installerName } from "./release/version.mjs";

const root = resolve(import.meta.dirname, "..");
const version = await currentVersion(root);
const path = installerPath(root, version);
if (process.argv.includes("--clean")) {
  for (const file of [path, recordPath(root, version)])
    await rm(file, { force: true });
  process.exit(0);
}
await stat(path).catch(() => {
  throw Error(`${installerName(version)} ができていません`);
});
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
