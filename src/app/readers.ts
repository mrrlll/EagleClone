import type { Asset } from "../generated/Asset";

/** Files that open in the main area instead of the image preview. */
type ReaderKind = "font" | "pdf" | "document" | "sheet";
export function isVisualMedia(asset: Asset) {
  return (
    asset.kind === "video" || (asset.kind === "image" && !readerKind(asset))
  );
}

export function readerKind(asset: Pick<Asset, "path"> & Partial<Pick<Asset, "kind">> | null | undefined): ReaderKind | null {
  if (!asset) return null;
  if (
    asset.kind === "font" ||
    asset.kind === "document" ||
    asset.kind === "sheet"
  )
    return asset.kind;
  return /\.pdf$/i.test(asset.path) ? "pdf" : null;
}
