import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

export async function withFileLock(path, action, { exclusive = false } = {}) {
  const lock = spawn(
    "pwsh.exe",
    [
      "-NoProfile",
      "-Command",
      "$file = [IO.File]::Open($env:EAGLE_TEST_LOCK_PATH, 'Open', 'Read', $env:EAGLE_TEST_LOCK_SHARE); [Console]::WriteLine('locked'); [void][Console]::ReadLine(); $file.Dispose()",
    ],
    {
      windowsHide: true,
      env: {
        ...process.env,
        EAGLE_TEST_LOCK_PATH: path,
        EAGLE_TEST_LOCK_SHARE: exclusive ? "None" : "ReadWrite",
      },
    },
  );
  const exit = once(lock, "exit");
  try {
    const first = await Promise.race([once(lock.stdout, "data"), exit]);
    assert.match(String(first[0]), /locked/);
    await action();
  } finally {
    if (lock.exitCode === null) lock.stdin.end("\n");
    await exit;
  }
}
