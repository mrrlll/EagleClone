import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { root } from "./app.mjs";

export function launchExternal(app, ...paths) {
  return promisify(execFile)(join(root, "target/debug/eagleclone.exe"), paths, {
    cwd: app.originals,
    env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: app.data },
    windowsHide: true,
    timeout: 15000,
  });
}
