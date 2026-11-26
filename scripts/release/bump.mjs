import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { releaseChangelog } from "./changelog.mjs";
import {
  nextVersion,
  readVersions,
  rewriteVersions,
  sharedVersion,
} from "./version.mjs";

/** Today in the releaser's time zone, as YYYY-MM-DD. */
export function today(now = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export async function bumpVersion(root, request, date = today()) {
  const { texts, places } = await readVersions(root);
  const from = sharedVersion(places);
  const to = nextVersion(from, request);
  const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
  // Everything is worked out before the first write, so a failure changes nothing.
  const files = rewriteVersions(texts, to);
  files.set("CHANGELOG.md", releaseChangelog(changelog, to, date));
  for (const [file, text] of files) await writeFile(join(root, file), text);
  return { from, to, files: [...files.keys()] };
}
