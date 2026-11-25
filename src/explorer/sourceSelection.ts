import type { Source } from "../generated/Source";

export type SourceAnchor = Source;
const prefix = (path: string) => (path.endsWith("\\") ? path : `${path}\\`);
const within = (path: string, root: string) =>
  path === root || path.startsWith(prefix(root));

export function resolveSourceSelection(
  path: string | null,
  anchor: SourceAnchor | null,
  roots: Source[],
) {
  if (path === null) return { path: null, anchor: null };
  if (anchor?.identity && within(path, anchor.path)) {
    const moved = roots.find((root) => root.identity === anchor.identity);
    if (moved && moved.path !== anchor.path) {
      const relative =
        path === anchor.path ? "" : path.slice(prefix(anchor.path).length);
      return {
        path: relative ? prefix(moved.path) + relative : moved.path,
        anchor: moved,
      };
    }
  }
  const root = roots
    .filter((root) => within(path, root.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return { path, anchor: root ?? null };
}
