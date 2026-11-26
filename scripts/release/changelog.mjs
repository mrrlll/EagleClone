// CHANGELOG.md: "## 未リリース" on top, then "## x.y.z - YYYY-MM-DD" per
// release, newest first.
const unreleased = "未リリース";

/** The "## " sections: where each heading starts and where its body is. */
function sections(text) {
  const headings = [...text.matchAll(/^## +([^\r\n]+?)[ \t]*(?=\r?$)/gm)];
  return headings.map((match, i) => ({
    title: match[1],
    start: match.index,
    bodyStart: match.index + match[0].length,
    end: headings[i + 1]?.index ?? text.length,
  }));
}

const versionOf = (title) =>
  /^(\d+\.\d+\.\d+) - \d{4}-\d{2}-\d{2}$/.exec(title)?.[1];

const hasEntry = (body) => /^\s*[-*] +\S/m.test(body);

/** The notes of one released version, for the GitHub Release. */
export function versionNotes(text, version) {
  const found = sections(text).filter((s) => versionOf(s.title) === version);
  if (found.length !== 1)
    throw Error(
      `CHANGELOG.md に「## ${version} - 日付」の節が ${found.length} 個あります（1 個のはず）`,
    );
  const body = text.slice(found[0].bodyStart, found[0].end).trim();
  if (!hasEntry(body))
    throw Error(`CHANGELOG.md の ${version} の節に項目がありません`);
  return body.replaceAll("\r\n", "\n") + "\n";
}

/** Turns 未リリース into `version` and adds a new empty 未リリース above it. */
export function releaseChangelog(text, version, date) {
  const all = sections(text);
  const found = all.filter((s) => s.title === unreleased);
  if (found.length !== 1 || found[0] !== all[0])
    throw Error(
      `CHANGELOG.md の最初の節を「## ${unreleased}」（1 個だけ）にしてください`,
    );
  if (all.some((s) => versionOf(s.title) === version))
    throw Error(`CHANGELOG.md にはすでに ${version} の節があります`);
  const [section] = found;
  if (!hasEntry(text.slice(section.bodyStart, section.end)))
    throw Error(`CHANGELOG.md の「${unreleased}」に項目がありません`);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return (
    text.slice(0, section.start) +
    `## ${unreleased}${eol}${eol}## ${version} - ${date}` +
    text.slice(section.bodyStart)
  );
}
