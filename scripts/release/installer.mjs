// Checks the setup.exe that `pnpm build:installer` made, and the record of
// which commit it was built from (read again by `pnpm release:publish`).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installerFolder, installerName } from "./version.mjs";

export const installerPath = (root, version) =>
  join(root, installerFolder, installerName(version));
export const recordPath = (root, version) =>
  `${installerPath(root, version)}.json`;

export const sha256 = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/** The version Windows shows in the file's properties. */
export function productVersion(path) {
  return execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-Item -LiteralPath $env:EAGLECLONE_SETUP).VersionInfo.ProductVersion",
    ],
    { encoding: "utf8", env: { ...process.env, EAGLECLONE_SETUP: path } },
  ).trim();
}

/** Why the setup.exe of `version` cannot be released (empty when it can). */
export async function installerProblems(
  root,
  version,
  { head, readProductVersion = productVersion },
) {
  const path = installerPath(root, version);
  let hash;
  try {
    hash = await sha256(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [
      `${installerFolder}/${installerName(version)} がありません。pnpm build:installer を実行してください`,
    ];
  }
  const problems = [];
  const found = readProductVersion(path);
  if (found !== version)
    problems.push(`setup.exe の版が違います: ${found}（${version} のはず）`);
  let record;
  try {
    record = JSON.parse(await readFile(recordPath(root, version), "utf8"));
  } catch {
    problems.push(
      "setup.exe のビルドの記録がありません。pnpm build:installer を実行してください",
    );
    return problems;
  }
  if (record.sha256 !== hash)
    problems.push("setup.exe がビルドの記録と一致しません");
  if (record.commit !== head || record.dirty)
    problems.push(
      `setup.exe は今の HEAD からビルドしたものではありません（${record.commit.slice(0, 7)}${record.dirty ? "、未コミットの変更あり" : ""}）。pnpm build:installer を実行し直してください`,
    );
  return problems;
}

export async function writeInstallerRecord(root, version, { commit, dirty }) {
  const record = {
    version,
    commit,
    dirty,
    sha256: await sha256(installerPath(root, version)),
  };
  await writeFile(
    recordPath(root, version),
    JSON.stringify(record, null, 2) + "\n",
  );
  return record;
}
