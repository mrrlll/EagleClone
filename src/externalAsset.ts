export function isUnregistered(id: string): boolean {
  return id.startsWith("external-") || id.startsWith("recent-");
}
