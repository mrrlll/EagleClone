import { cp, mkdir, realpath, rm } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
const root = await realpath(resolve(import.meta.dirname, ".."));
const target = resolve(root, "target", "release", "browser-extension");
await mkdir(target, { recursive: true });
const actual = await realpath(target);
const path = relative(root, actual);
if (path.startsWith("..") || isAbsolute(path))
  throw Error("Collector output escaped workspace");
// Start clean so files of an earlier build (old chunks) are not shipped.
await rm(actual, { recursive: true, force: true });
await mkdir(actual, { recursive: true });
await cp(resolve(root, "browser-extension", "dist"), actual, {
  recursive: true,
  force: true,
});
console.log(`Collector extension: ${actual}`);
