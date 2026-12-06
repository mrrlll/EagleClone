// @vitest-environment node
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bumpVersion } from "./bump.mjs";
import { releaseChangelog, versionNotes } from "./changelog.mjs";
import { installerPath, writeInstallerRecord } from "./installer.mjs";
import { publish } from "./publish.mjs";
import {
  currentVersion,
  nextVersion,
  readVersions,
  versionPlaces,
} from "./version.mjs";

const repository = resolve(import.meta.dirname, "../..");
const folders = [];
afterEach(async () => {
  for (const folder of folders.splice(0))
    await rm(folder, { recursive: true, force: true });
});

const changelog = [
  "# 変更履歴",
  "",
  "## 未リリース",
  "",
  "### 機能追加",
  "",
  "- 版の表示（#55）",
  "",
  "## 0.1.0 - 2026-11-21",
  "",
  "- 最初の版",
  "",
].join("\n");

/** A copy of the files a release reads, taken from this repository. */
async function copy() {
  const root = await mkdtemp(join(tmpdir(), "eagleclone-release-test-"));
  folders.push(root);
  const files = new Set([
    "Cargo.toml",
    ...versionPlaces.map((p) => p.file),
    ...(await readdir(join(repository, "src-tauri")))
      .filter((name) => /^tauri\..*conf\.json$/.test(name))
      .map((name) => `src-tauri/${name}`),
  ]);
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await cp(join(repository, file), join(root, file));
  }
  await writeFile(join(root, "CHANGELOG.md"), changelog);
  return root;
}

const text = (root, file) => readFile(join(root, file), "utf8");
const edit = async (root, file, from, to) => {
  const before = await text(root, file);
  const after = before.replace(from, to);
  expect(after).not.toBe(before);
  await writeFile(join(root, file), after);
};

describe("this repository", () => {
  it("has the same version everywhere, with its notes", async () => {
    const version = await currentVersion(repository);
    expect(
      versionNotes(await text(repository, "CHANGELOG.md"), version),
    ).toContain("- ");
  });
});

describe("nextVersion", () => {
  it("raises the requested part", () => {
    expect(nextVersion("0.2.3", "patch")).toBe("0.2.4");
    expect(nextVersion("0.2.3", "minor")).toBe("0.3.0");
    expect(nextVersion("0.2.3", "major")).toBe("1.0.0");
    expect(nextVersion("0.9.0", "0.10.0")).toBe("0.10.0");
  });
  it("refuses an older, equal or malformed version", () => {
    for (const wanted of ["0.2.3", "0.2.2", "0.1.9", "v0.3.0", "0.3", "00.3.0"])
      expect(() => nextVersion("0.2.3", wanted)).toThrow();
  });
});

describe("release:version", () => {
  it("sets every place, keeps line endings and changes nothing else", async () => {
    const root = await copy();
    const from = await currentVersion(root);
    const to = nextVersion(from, "minor");
    const before = await readVersions(root);
    const result = await bumpVersion(root, "minor", "2026-12-01");
    expect(result.to).toBe(to);
    const after = await readVersions(root);
    expect(after.places.map((p) => p.version)).toEqual(
      versionPlaces.map(() => to),
    );
    for (const [file, old] of before.texts) {
      const changed = (await text(root, file))
        .split("\n")
        .filter((line, i) => line !== old.split("\n")[i]);
      const expected = versionPlaces.filter((p) => p.file === file).length;
      expect([file, changed.length]).toEqual([file, expected]);
      expect((await text(root, file)).split("\n").length).toBe(
        old.split("\n").length,
      );
    }
    expect(await text(root, "CHANGELOG.md")).toContain(
      `## 未リリース\n\n## ${to} - 2026-12-01\n\n### 機能追加`,
    );
  });

  it("writes nothing when 未リリース has no entry", async () => {
    const root = await copy();
    await edit(root, "CHANGELOG.md", "- 版の表示（#55）\n", "");
    const before = await text(root, "package.json");
    await expect(bumpVersion(root, "minor")).rejects.toThrow(
      "項目がありません",
    );
    expect(await text(root, "package.json")).toBe(before);
  });

  it("fails when the versions differ", async () => {
    const root = await copy();
    const version = await currentVersion(root);
    await edit(
      root,
      "crates/catalog/Cargo.toml",
      `version = "${version}"`,
      'version = "9.0.0"',
    );
    await expect(bumpVersion(root, "minor")).rejects.toThrow(
      "版がそろっていません",
    );
  });

  it("fails when a listed place is gone", async () => {
    const root = await copy();
    await edit(root, "src-tauri/Cargo.toml", /^version = .*$/m, "");
    await expect(readVersions(root)).rejects.toThrow("src-tauri/Cargo.toml");
  });

  it("fails on a workspace member the list does not know", async () => {
    const root = await copy();
    await edit(root, "Cargo.toml", '"src-tauri"', '"src-tauri", "crates/new"');
    await expect(readVersions(root)).rejects.toThrow("crates/new/Cargo.toml");
  });

  it("fails on a local Cargo.lock package the list does not know", async () => {
    const root = await copy();
    const lock = await text(root, "Cargo.lock");
    await writeFile(
      join(root, "Cargo.lock"),
      `${lock}\n[[package]]\nname = "eagleclone-new"\nversion = "0.1.0"\n`,
    );
    await expect(readVersions(root)).rejects.toThrow("eagleclone-new");
  });

  it("fails when an extra Tauri config sets its own version", async () => {
    const root = await copy();
    await writeFile(
      join(root, "src-tauri/tauri.extra.conf.json"),
      '{"version":"0.1.0"}',
    );
    await expect(readVersions(root)).rejects.toThrow("tauri.extra.conf.json");
  });
});

describe("CHANGELOG", () => {
  it("keeps CRLF and moves the entries under the new version", () => {
    const next = releaseChangelog(
      changelog.replaceAll("\n", "\r\n"),
      "0.2.0",
      "2026-12-01",
    );
    expect(next.replaceAll("\r\n", "")).not.toContain("\n");
    expect(versionNotes(next, "0.2.0")).toBe(
      "### 機能追加\n\n- 版の表示（#55）\n",
    );
    expect(versionNotes(next, "0.1.0")).toBe("- 最初の版\n");
  });

  it("refuses a version it already has, or a missing one", () => {
    expect(() => releaseChangelog(changelog, "0.1.0", "2026-12-01")).toThrow(
      "すでに",
    );
    expect(() => versionNotes(changelog, "0.2.0")).toThrow("0 個");
  });
});

describe("release:publish", () => {
  const head = "a".repeat(40);
  const releaseNote = "- テスト用の公開内容";

  /** A copy prepared by the version bump, with an installer and git/gh answers. */
  async function ready(answers = {}) {
    const root = await copy();
    const version = await currentVersion(root);
    await writeFile(
      join(root, "CHANGELOG.md"),
      `# 変更履歴\n\n## 未リリース\n\n## ${version} - 2026-12-01\n\n${releaseNote}\n`,
    );
    const setup = installerPath(root, version);
    await mkdir(dirname(setup), { recursive: true });
    await writeFile(setup, "setup");
    await writeInstallerRecord(root, version, { commit: head, dirty: false });
    const changes = [];
    const logs = [];
    const state = {
      "rev-parse HEAD": head,
      "status --porcelain": "",
      "rev-parse --abbrev-ref": "main",
      "ls-remote origin": `${head}\trefs/heads/main`,
      "tag --list": "",
      "release list": "[]",
      ...answers,
    };
    const run = (command, args) => {
      const key = Object.keys(state).find((k) => args.join(" ").startsWith(k));
      if (key) return state[key];
      changes.push([command, ...args]);
      return "";
    };
    const options = {
      run,
      log: (line) => logs.push(line),
      readProductVersion: () => version,
    };
    return { root, version, setup, changes, logs, options };
  }

  it("tags, pushes and creates the release with setup.exe", async () => {
    const { root, version, setup, changes, options } = await ready();
    await publish(root, options);
    expect(changes.map((c) => c.slice(0, 3))).toEqual([
      ["git", "tag", "-a"],
      ["git", "push", "origin"],
      ["gh", "release", "create"],
    ]);
    expect(changes[0]).toContain(`v${version}`);
    expect(changes[2]).toContain(setup);
  });

  it("only shows the steps and the notes on a dry run", async () => {
    const { root, changes, logs, options } = await ready();
    await publish(root, { ...options, dryRun: true });
    expect(changes).toEqual([]);
    expect(logs.join("\n")).toContain("gh release create");
    expect(logs.join("\n")).toContain(releaseNote);
  });

  it("does nothing when the current version has no release notes", async () => {
    const { root, changes, options } = await ready();
    await edit(root, "CHANGELOG.md", releaseNote, "");
    await expect(publish(root, options)).rejects.toThrow("節に項目がありません");
    expect(changes).toEqual([]);
  });

  it.each([
    ["a local tag", { "tag --list": "v0.0.0" }, "すでにあります（手元）"],
    ["changes in the tree", { "status --porcelain": " M a" }, "未コミット"],
    ["another branch", { "rev-parse --abbrev-ref": "topic" }, "main で"],
    [
      "a different origin/main",
      { "ls-remote origin": `${"b".repeat(40)}\trefs/heads/main` },
      "一致しません",
    ],
  ])("does nothing with %s", async (_, answers, message) => {
    const { root, changes, options } = await ready(answers);
    await expect(publish(root, options)).rejects.toThrow(message);
    expect(changes).toEqual([]);
  });

  it("does nothing when the tag or a release exists on GitHub", async () => {
    const { root, version, changes, options } = await ready();
    const tag = `v${version}`;
    const taken = await ready({
      "ls-remote origin": `${head}\trefs/heads/main\n${head}\trefs/tags/${tag}`,
      "release list": JSON.stringify([{ tagName: tag }]),
    });
    await expect(publish(taken.root, taken.options)).rejects.toThrow(
      /（origin）[\s\S]*GitHub Release/,
    );
    expect([...changes, ...taken.changes]).toEqual([]);
    await publish(root, { ...options, dryRun: true });
  });

  it("does nothing with a setup.exe of another version or build", async () => {
    const wrong = await ready();
    await expect(
      publish(wrong.root, {
        ...wrong.options,
        readProductVersion: () => "9.9.9",
      }),
    ).rejects.toThrow("版が違います");

    const stale = await ready();
    await writeInstallerRecord(stale.root, stale.version, {
      commit: "c".repeat(40),
      dirty: false,
    });
    await expect(publish(stale.root, stale.options)).rejects.toThrow(
      "今の HEAD からビルドしたものではありません",
    );

    await writeFile(stale.setup, "another");
    await expect(publish(stale.root, stale.options)).rejects.toThrow(
      "記録と一致しません",
    );

    await rm(stale.setup);
    await expect(publish(stale.root, stale.options)).rejects.toThrow(
      "がありません",
    );
    expect([...wrong.changes, ...stale.changes]).toEqual([]);
  });
});
