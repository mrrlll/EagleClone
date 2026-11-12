// Migration helper: removes every rule (or selector within a rule) whose
// selector matches a pattern, so an area can be restyled from a clean slate
// instead of overriding the layers underneath. Removed rules are printed.
//
// Usage: node scripts/drop-css.mjs '<selector regex>' file.css [file.css...]
import { readFileSync, writeFileSync } from "node:fs";

// "@file" reads the pattern from a file, which avoids shell quoting of "|".
const argument = process.argv[2];
const pattern = new RegExp(
  argument.startsWith("@")
    ? readFileSync(argument.slice(1), "utf8").trim()
    : argument,
);

function strip(css) {
  let out = "";
  let removed = "";
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) {
      out += css.slice(i);
      break;
    }
    let depth = 1;
    let close = open + 1;
    while (close < css.length && depth) {
      if (css[close] === "{") depth++;
      else if (css[close] === "}") depth--;
      close++;
    }
    const head = css.slice(i, open);
    const body = css.slice(open, close);
    // Comments and blank lines before the selector stay where they are.
    const lead = head.match(/^(\s*(\/\*[\s\S]*?\*\/\s*)*)/)[0];
    const selector = head.slice(lead.length);
    if (selector.trimStart().startsWith("@")) {
      if (/^@(media|supports|layer)/.test(selector.trim())) {
        const inner = strip(body.slice(1, -1));
        removed += inner.removed;
        if (inner.out.trim()) out += `${lead}${selector}{${inner.out}}`;
        else out += lead;
      } else out += head + body;
    } else {
      const parts = selector.split(",").map((part) => part.trim());
      const keep = parts.filter((part) => !pattern.test(part));
      if (keep.length === parts.length) out += head + body;
      else {
        removed += `${parts.filter((part) => pattern.test(part)).join(",\n")} ${body}\n`;
        out += keep.length ? `${lead}${keep.join(",\n")} ${body}` : lead;
      }
    }
    i = close;
  }
  return { out, removed };
}

for (const path of process.argv.slice(3)) {
  const { out, removed } = strip(readFileSync(path, "utf8"));
  writeFileSync(path, out.replace(/\n{3,}/g, "\n\n"));
  console.log(`/* ---- removed from ${path} ---- */\n${removed}`);
}
