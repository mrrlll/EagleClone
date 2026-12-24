import { readFile } from "node:fs/promises";
import { resolve, basename } from "node:path";
import { currentVersion } from "./release/version.mjs";
import { verifyHtmlHost } from "./verify-html-host.mjs";

// A quick build consistency check: stale UI with a newer IPC contract would
// otherwise turn structured backend failures into unreadable object strings.
const root = resolve(import.meta.dirname, "..");
// Every file that holds the app version must agree before anything ships.
const version = await currentVersion(root);
console.log(`Version ${version} in every version file`);
const html = await readFile(resolve(root, "dist/index.html"), "utf8");
const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(
  (match) => basename(match[1]),
);
if (
  !assets.some((name) => name.endsWith(".js")) ||
  !assets.some((name) => name.endsWith(".css"))
) {
  throw Error("Built HTML does not reference the application JS and CSS");
}
const binary = await readFile(resolve(root, "target/release/eagleclone.exe"));
const missing = assets.filter((name) => !binary.includes(Buffer.from(name)));
if (missing.length)
  throw Error(
    `Desktop binary contains an older UI; rebuild after pnpm build: ${missing.join(", ")}`,
  );
console.log(`Desktop UI matches dist: ${assets.join(", ")}`);

console.log(
  "Desktop HTML host",
  await verifyHtmlHost(resolve(root, "target/release/html-host")),
);
