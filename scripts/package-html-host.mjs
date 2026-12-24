import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

const root = await realpath(resolve(import.meta.dirname, ".."));
const stagingParent = join(root, "target", "release");
const staging = join(stagingParent, "html-host");
await mkdir(stagingParent, { recursive: true });
const absolute = await realpath(stagingParent);
if (
  relative(root, absolute).startsWith("..") ||
  isAbsolute(relative(root, absolute))
)
  throw Error("HTML publication directory is outside the workspace");
const scratch = await mkdtemp(join(absolute, "html-host-build-"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
try {
  const project = join(root, "src-tauri", "html-host", "HtmlHost.csproj");
  const output = join(scratch, "publish");
  const offline = process.env.EAGLECLONE_HTML_NUGET_SOURCE;
  const build = spawnSync(
    "dotnet",
    [
      "publish",
      project,
      "--configuration",
      "Release",
      "--runtime",
      "win-x64",
      "--self-contained",
      "true",
      "-p:RuntimeFrameworkVersion=10.0.16",
      "-p:PublishSingleFile=false",
      "-p:PublishTrimmed=false",
      "-p:DebugType=None",
      `-p:BaseIntermediateOutputPath=${scratch.replaceAll("\\", "/")}/obj/`,
      `-p:BaseOutputPath=${scratch.replaceAll("\\", "/")}/bin/`,
      "--output",
      output,
      ...(offline ? ["--source", offline, "-p:NuGetAudit=false"] : []),
    ],
    { stdio: "inherit" },
  );
  if (build.status !== 0)
    throw build.error ?? Error("Self-contained HtmlHost publication failed");
  const files = [];
  async function inventory(directory, prefix = "") {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = prefix + entry.name;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await inventory(full, path + "/");
      else if (entry.isFile()) {
        const content = await readFile(full);
        files.push({ path, bytes: content.length, sha256: hash(content) });
      } else throw Error(`Unexpected entry in published host: ${path}`);
    }
  }
  await inventory(output);
  files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  for (const required of [
    "HtmlHost.exe",
    "HtmlHost.dll",
    "hostpolicy.dll",
    "coreclr.dll",
    "WebView2Loader.dll",
  ])
    if (!files.some(({ path }) => path === required))
      throw Error(`Missing published file ${required}`);
  const contract = {
    protocol: 1,
    rid: "win-x64",
    dotnet: "10.0.16",
    webview: "159.0.4402.78",
    files,
  };
  const buildId = hash(JSON.stringify(contract));
  const next = join(scratch, "next");
  await mkdir(next);
  await rename(output, join(next, buildId));
  await writeFile(
    join(next, "manifest.json"),
    JSON.stringify({ buildId, ...contract }) + "\n",
  );
  // Build staging is disposable. Never clean a junction or an external directory.
  const existing = await realpath(staging).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (relative(staging, existing) !== "")
      throw Error("HTML host staging is not a plain directory");
    await rm(staging, { recursive: true });
  }
  await rename(next, staging);
  console.log(
    `HtmlHost ${buildId}: ${files.length} files, ${files.reduce((total, file) => total + file.bytes, 0)} bytes`,
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
