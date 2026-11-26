// Where the app's version is written. `readVersions` fails when a listed place
// is missing, and when the repository has a place the list does not know.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

/** Every file holding the app version, and how to find it there. */
export const versionPlaces = [
  { file: "package.json", kind: "json" },
  { file: "src-tauri/tauri.conf.json", kind: "json" },
  { file: "src-tauri/Cargo.toml", kind: "cargo" },
  { file: "crates/catalog/Cargo.toml", kind: "cargo" },
  { file: "crates/collector-host/Cargo.toml", kind: "cargo" },
  { file: "Cargo.lock", kind: "lock", crate: "eagleclone" },
  { file: "Cargo.lock", kind: "lock", crate: "catalog" },
  { file: "Cargo.lock", kind: "lock", crate: "eagleclone-collector-host" },
];

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parse(version) {
  const match = semver.exec(version);
  if (!match) throw Error(`版は x.y.z の形にしてください: ${version}`);
  return match.slice(1).map(Number);
}

/** `patch`, `minor`, `major` or an exact version newer than `current`. */
export function nextVersion(current, request) {
  const [major, minor, patch] = parse(current);
  if (request === "major") return `${major + 1}.0.0`;
  if (request === "minor") return `${major}.${minor + 1}.0`;
  if (request === "patch") return `${major}.${minor}.${patch + 1}`;
  const wanted = parse(request);
  const order = [major, minor, patch]
    .map((part, i) => Math.sign(wanted[i] - part))
    .find((sign) => sign !== 0);
  if (order !== 1)
    throw Error(
      `新しい版は今の版 ${current} より大きくしてください: ${request}`,
    );
  return request;
}

/** The span of the version text in `text` for one place. */
function locate(text, place) {
  const label = place.crate ? `${place.file} の ${place.crate}` : place.file;
  let pattern;
  let from = 0;
  let to = text.length;
  if (place.kind === "json") {
    // Two spaces of indent: the top-level key only.
    pattern = /^( {2}"version"\s*:\s*")([^"\r\n]*)"/dgm;
  } else if (place.kind === "cargo") {
    const header = /^\[package\][ \t]*\r?$/m.exec(text);
    if (!header)
      throw Error(`版が見つかりません: ${label}（[package] がない）`);
    from = header.index + header[0].length;
    const next = /^\[/m.exec(text.slice(from));
    if (next) to = from + next.index;
    pattern = /^(version\s*=\s*")([^"\r\n]*)"/dgm;
  } else {
    pattern = new RegExp(
      `^(name = "${place.crate}"\\r?\\nversion = ")([^"\\r\\n]*)"`,
      "dgm",
    );
  }
  const found = [...text.slice(from, to).matchAll(pattern)];
  if (found.length !== 1)
    throw Error(
      `版が見つかりません: ${label}（${found.length} か所。1 か所だけのはず）`,
    );
  const [start, end] = found[0].indices[2];
  return { start: from + start, end: from + end, label };
}

/** Fails when the repository holds a version the list above does not. */
async function checkCoverage(root, read) {
  const missed = [];
  const manifest = await read("Cargo.toml");
  const members = /^members\s*=\s*\[([^\]]*)\]/m.exec(manifest);
  if (!members) throw Error("Cargo.toml の members が読めません");
  for (const [, member] of members[1].matchAll(/"([^"]+)"/g)) {
    const file = `${member}/Cargo.toml`;
    if (!versionPlaces.some((p) => p.file === file)) missed.push(file);
  }
  // Packages without `source` are the ones built from this repository.
  for (const block of (await read("Cargo.lock")).split(/^\[\[package\]\]/m)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    if (!name || /^source = /m.test(block)) continue;
    if (!versionPlaces.some((p) => p.crate === name))
      missed.push(`Cargo.lock の ${name}`);
  }
  // Extra Tauri configs are merged over tauri.conf.json and could override it.
  for (const name of await readdir(join(root, "src-tauri"))) {
    if (!/^tauri\..+\.conf\.json$/.test(name)) continue;
    if ("version" in JSON.parse(await read(`src-tauri/${name}`)))
      missed.push(`src-tauri/${name}`);
  }
  if (missed.length)
    throw Error(
      `scripts/release/version.mjs の一覧にない版の記述があります: ${missed.join(", ")}`,
    );
}

/** The text of every listed file, with each place's current version. */
export async function readVersions(root) {
  const texts = new Map();
  const read = async (file) => {
    if (!texts.has(file))
      texts.set(file, await readFile(join(root, file), "utf8"));
    return texts.get(file);
  };
  await checkCoverage(root, read);
  const places = [];
  for (const place of versionPlaces) {
    const text = await read(place.file);
    const span = locate(text, place);
    places.push({
      ...place,
      label: span.label,
      version: text.slice(span.start, span.end),
    });
  }
  return { texts, places };
}

/** The one version every place agrees on. */
export function sharedVersion(places) {
  const expected = places[0].version;
  if (places.some((p) => p.version !== expected))
    throw Error(
      `版がそろっていません:\n${places.map((p) => `  ${p.label}: ${p.version}`).join("\n")}`,
    );
  parse(expected);
  return expected;
}

export async function currentVersion(root) {
  return sharedVersion((await readVersions(root)).places);
}

/** New contents (by file) with every place set to `version`. */
export function rewriteVersions(texts, version) {
  const result = new Map();
  for (const place of versionPlaces) {
    const text = result.get(place.file) ?? texts.get(place.file);
    // Located again each time: an earlier replacement may have moved it.
    const { start, end } = locate(text, place);
    result.set(place.file, text.slice(0, start) + version + text.slice(end));
  }
  return result;
}

export const installerName = (version) => `EagleClone_${version}_x64-setup.exe`;

export const installerFolder = "target/release/bundle/nsis";
