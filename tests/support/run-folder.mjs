// A fresh `target/<prefix>XXXXXX` folder for one test run. Earlier runs with
// the same prefix are removed first, so only the latest run of each test is
// kept (its report.json, screenshots and failure.png stay for inspection).
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const target = resolve(import.meta.dirname, "../../target");

export async function runFolder(prefix) {
  // mkdtemp appends exactly six characters: "e2e-" never matches
  // "e2e-video-XXXXXX".
  const earlier = new RegExp(
    `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[A-Za-z0-9]{6}$`,
  );
  const names = await readdir(target).catch(() => []);
  for (const name of names.filter((n) => earlier.test(n)))
    await rm(join(target, name), {
      recursive: true,
      force: true,
      maxRetries: 3,
    }).catch((error) =>
      console.warn(`could not remove target/${name}: ${error}`),
    );
  return mkdtemp(join(target, prefix));
}
