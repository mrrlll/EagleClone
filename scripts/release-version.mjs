// `pnpm release:version <patch|minor|major|x.y.z>`: sets the app version in
// every file that holds it and closes CHANGELOG.md's 未リリース section. It
// does not commit or tag; the change goes to main through a pull request.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bumpVersion } from "./release/bump.mjs";

const args = process.argv.slice(2);
if (args.length !== 1) {
  console.error("使い方: pnpm release:version <patch|minor|major|x.y.z>");
  process.exit(1);
}
try {
  const root = resolve(fileURLToPath(import.meta.url), "../..");
  const result = await bumpVersion(root, args[0]);
  console.log(`版を ${result.from} から ${result.to} にしました。`);
  for (const file of result.files) console.log(`  ${file}`);
  console.log(
    "CHANGELOG.md の内容を見直してから、PR を作って main に入れてください。",
  );
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
