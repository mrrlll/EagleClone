// The second half of a release: tag main's version, push the tag and create
// the GitHub Release with setup.exe attached.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { versionNotes } from "./changelog.mjs";
import { installerPath, installerProblems } from "./installer.mjs";
import { currentVersion } from "./version.mjs";

/** Runs a command and returns its output; throws when it fails. */
export const commandRunner = (root) => (command, args) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** What stands in the way of releasing; nothing is changed. */
export async function releaseProblems(
  root,
  version,
  run,
  { readProductVersion } = {},
) {
  const tag = `v${version}`;
  const problems = [];
  const head = run("git", ["rev-parse", "HEAD"]);
  if (run("git", ["status", "--porcelain"]) !== "")
    problems.push("作業ツリーに未コミットの変更があります");
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main")
    problems.push(`main で実行してください（今は ${branch}）`);
  // ls-remote asks origin itself and changes nothing here.
  const remote = run("git", [
    "ls-remote",
    "origin",
    "refs/heads/main",
    `refs/tags/${tag}`,
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
  const remoteMain = remote.find(([, ref]) => ref === "refs/heads/main")?.[0];
  if (remoteMain !== head)
    problems.push("今の HEAD が origin の main と一致しません");
  if (run("git", ["tag", "--list", tag]) !== "")
    problems.push(`タグ ${tag} がすでにあります（手元）`);
  if (remote.some(([, ref]) => ref === `refs/tags/${tag}`))
    problems.push(`タグ ${tag} がすでにあります（origin）`);
  try {
    // Drafts have no tag yet, so the tag checks above do not see them.
    const releases = JSON.parse(
      run("gh", ["release", "list", "--limit", "1000", "--json", "tagName"]),
    );
    if (releases.some((r) => r.tagName === tag))
      problems.push(`${tag} の GitHub Release がすでにあります`);
  } catch (error) {
    problems.push(
      `gh で Release の一覧を読めません（gh auth status を確認）: ${error.message}`,
    );
  }
  problems.push(
    ...(await installerProblems(root, version, { head, readProductVersion })),
  );
  return { problems, head };
}

export async function publish(
  root,
  { dryRun = false, run = commandRunner(root), log = console.log, ...options },
) {
  const version = await currentVersion(root);
  const tag = `v${version}`;
  const setup = installerPath(root, version);
  let notes;
  let notesProblem;
  try {
    notes = versionNotes(
      await readFile(join(root, "CHANGELOG.md"), "utf8"),
      version,
    );
  } catch (error) {
    notesProblem = error.message;
  }
  const { problems, head } = await releaseProblems(root, version, run, options);
  if (notesProblem) problems.unshift(notesProblem);

  const steps = (notesFile) => [
    ["git", ["tag", "-a", tag, "-m", `EagleClone ${version}`, head]],
    ["git", ["push", "origin", `refs/tags/${tag}`]],
    [
      "gh",
      [
        "release",
        "create",
        tag,
        setup,
        "--verify-tag",
        "--title",
        `EagleClone ${version}`,
        "--notes-file",
        notesFile,
      ],
    ],
  ];
  const show = ([command, args]) =>
    [command, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(" ");

  if (dryRun) {
    log(`[dry-run] ${tag}（${head.slice(0, 7)}）。何も作りません。`);
    log("実行する内容:");
    for (const step of steps("<CHANGELOG から抜き出した本文>"))
      log(`  ${show(step)}`);
    if (notes) log(`Release の本文:\n${notes}`);
  }
  if (problems.length)
    throw Error(
      `${dryRun ? "このままでは公開できません" : "公開を中止しました（何もしていません）"}:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  if (dryRun) {
    log("確認はすべて通りました。--dry-run を外すと公開します。");
    return;
  }

  const folder = await mkdtemp(join(tmpdir(), "eagleclone-release-"));
  try {
    const notesFile = join(folder, "notes.md");
    await writeFile(notesFile, notes);
    let tagged = false;
    for (const step of steps(notesFile)) {
      log(show(step));
      try {
        const output = run(...step);
        if (output) log(output);
      } catch (error) {
        if (tagged)
          log(
            `途中で失敗しました。Release ができていないことを確かめ、タグを消してからやり直してください:\n  git push origin :refs/tags/${tag}（push 済みのとき）\n  git tag -d ${tag}`,
          );
        throw error;
      }
      tagged = true;
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  log(`${tag} を公開しました。`);
}
