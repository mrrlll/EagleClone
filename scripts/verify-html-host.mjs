import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

export async function verifyHtmlHost(root) {
  const bytes = await readFile(join(root, "manifest.json"));
  const { buildId, ...contract } = JSON.parse(bytes);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  if (
    hash(JSON.stringify(contract)) !== buildId ||
    !/^[a-f0-9]{64}$/.test(buildId)
  )
    throw Error("Unexpected HTML host manifest identity");
  const expected = new Map(contract.files.map((file) => [file.path, file]));
  const installed = join(root, buildId);
  const outer = (await readdir(root)).sort();
  if (outer.join() !== [buildId, "manifest.json"].sort().join())
    throw Error(
      "The staging contains multiple HTML host builds or unlisted files",
    );
  async function verify(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) {
        if (![...expected.keys()].some((file) => file.startsWith(path + "/")))
          throw Error(`Unexpected directory: ${path}`);
        await verify(join(directory, entry.name), path + "/");
      } else {
        const record = expected.get(path);
        if (!entry.isFile() || !record)
          throw Error(`Unexpected entry: ${path}`);
        const file = await readFile(join(directory, entry.name));
        if (file.length !== record.bytes || hash(file) !== record.sha256)
          throw Error(`Published file changed: ${path}`);
        expected.delete(path);
      }
    }
  }
  await verify(installed);
  if (expected.size)
    throw Error(`Missing HTML host files: ${[...expected.keys()].join(", ")}`);
  return {
    buildId,
    manifestSha256: hash(bytes),
    files: contract.files.length,
    bytes: contract.files.reduce((total, file) => total + file.bytes, 0),
    runtime: contract.webview,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const root = process.argv[2] ?? "target/release/html-host";
  console.log(JSON.stringify(await verifyHtmlHost(resolve(root))));
}
