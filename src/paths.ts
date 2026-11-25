export function fileName(path: string) {
  return path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  );
}

/** The text after the last dot, including an empty suffix after a trailing dot. */
export function extension(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? undefined : name.slice(dot + 1);
}

/** Position of the dot for filename selection, or the end for dotfiles. */
export function stemEnd(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? dot : name.length;
}

/** Converts the Windows long-path form for display. */
export function plainPath(path: string) {
  return path.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? "\\\\" : ""));
}

/** The case-insensitive path key used for the file clipboard. */
export function pathKey(path: string) {
  return path
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/, "")
    .replaceAll("/", "\\")
    .toLowerCase();
}
