import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const pkg = await json(resolve(root, "package.json"));
for (const [name, expected] of Object.entries({
  ...pkg.dependencies,
  ...pkg.devDependencies,
})) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(expected))
    throw Error(`${name} is not pinned: ${expected}`);
  const installed = await json(
    resolve(root, "node_modules", name, "package.json"),
  );
  if (installed.version !== expected)
    throw Error(
      `${name}: expected ${expected}, installed ${installed.version}`,
    );
}
const [lock, installedLock] = await Promise.all([
  readFile(resolve(root, "pnpm-lock.yaml")),
  readFile(resolve(root, "node_modules/.pnpm/lock.yaml")),
]);
if (!lock.equals(installedLock))
  throw Error("Installed pnpm lock differs from workspace lock");
const result = {
  verifiedAt: new Date().toISOString(),
  packageManager: pkg.packageManager,
  dependencies: pkg.dependencies,
  devDependencies: pkg.devDependencies,
  directVersionsMatchInstalled: true,
  installedLockMatchesWorkspace: true,
};
await writeFile(
  resolve(root, "docs/verification/dependency-pins.json"),
  JSON.stringify(result, null, 2) + "\n",
);
console.log(
  `Verified ${Object.keys(pkg.dependencies).length + Object.keys(pkg.devDependencies).length} pinned dependencies and installed lock`,
);
