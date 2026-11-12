const MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/vnd.adobe.photoshop": "psd",
};
const EXTENSIONS = new Set(Object.values(MIME).concat(["jpeg", "tiff"]));
export function webUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return null;
  }
}
export function imageUrl(raw: string): string {
  if (raw.length > 40 * 1024 * 1024) throw Error("画像データが大きすぎます。");
  const url = new URL(raw);
  if (!["https:", "http:", "data:", "blob:"].includes(url.protocol))
    throw Error("ローカル画像はEagleCloneへ直接参照登録してください。");
  if (
    url.protocol === "data:" &&
    !/^data:image\/(?:png|jpeg|webp|gif|bmp|tiff|svg\+xml|avif|x-icon|vnd\.microsoft\.icon|vnd\.adobe\.photoshop)[;,]/i.test(
      raw,
    )
  )
    throw Error("対応している画像データを指定してください。");
  return url.href;
}
export function filename(raw: string, mime?: string): string {
  let base = raw;
  try {
    const url = new URL(raw);
    base = decodeURIComponent(url.pathname.split("/").pop() || "image");
  } catch {}
  base =
    Array.from(
      base.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, ""),
    )
      .slice(0, 80)
      .join("") || "image";
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(base))
    base = `_${base}`;
  const current = base.split(".").pop()?.toLowerCase() || "";
  const extension =
    MIME[mime?.split(";")[0].trim().toLowerCase() || ""] ||
    (EXTENSIONS.has(current) ? current : "png");
  return `${EXTENSIONS.has(current) ? base.slice(0, -current.length - 1) : base}.${extension}`;
}
export async function urlHash(url: string): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url)),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
