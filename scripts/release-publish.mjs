// `pnpm release:publish [--dry-run]`: run on main after the version pull
// request is merged and `pnpm build:installer` has made setup.exe.
import { resolve } from "node:path";
import { publish } from "./release/publish.mjs";

const args = process.argv.slice(2);
if (args.some((a) => a !== "--dry-run")) {
  console.error("使い方: pnpm release:publish [--dry-run]");
  process.exit(1);
}
try {
  await publish(resolve(import.meta.dirname, ".."), {
    dryRun: args.includes("--dry-run"),
  });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
