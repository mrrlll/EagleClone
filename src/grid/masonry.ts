export type { ViewMode } from "../generated/ViewMode";

export interface MasonryCell {
  index: number;
  lane: number;
  left: number;
  top: number;
  width: number;
  height: number;
  imageHeight: number;
}

export interface MasonryLayout {
  cells: MasonryCell[];
  columns: number;
  height: number;
}

export function layoutMasonry(
  images: readonly { width: number; height: number }[],
  availableWidth: number,
  targetWidth: number,
): MasonryLayout {
  const width = Number.isFinite(availableWidth)
    ? Math.max(1, availableWidth)
    : 800;
  const target = Number.isFinite(targetWidth) ? Math.max(1, targetWidth) : 170;
  const gap = 16;
  const columns = Math.max(1, Math.floor(width / (target + gap)));
  const cellWidth = (width - gap * (columns - 1)) / columns;
  const ends = Array<number>(columns).fill(0);
  const cells = images.map((image, index): MasonryCell => {
    let lane = 0;
    for (let column = 1; column < columns; column++) {
      if (ends[column] < ends[lane]) lane = column;
    }
    const ratio =
      image.width > 0 &&
      image.height > 0 &&
      Number.isFinite(image.width / image.height)
        ? image.width / image.height
        : 1;
    // Extreme panoramas/strips get a bounded frame. object-fit:contain keeps
    // their actual aspect ratio without cropping or allocating huge rows.
    const imageHeight =
      Math.max(1, cellWidth - 12) / Math.max(0.25, Math.min(4, ratio));
    const cell = {
      index,
      lane,
      left: lane * (cellWidth + gap),
      top: ends[lane],
      width: cellWidth,
      height: imageHeight + 60,
      imageHeight,
    };
    ends[lane] += cell.height + gap;
    return cell;
  });
  return { cells, columns, height: cells.length ? Math.max(...ends) - gap : 0 };
}

export function masonryNeighbor(
  layout: MasonryLayout,
  index: number,
  delta: -1 | 1,
): number {
  const current = layout.cells[index];
  if (!current) return index;
  const lane = layout.cells.filter((cell) => cell.lane === current.lane);
  const position = lane.findIndex((cell) => cell.index === index);
  return (
    lane[position + delta]?.index ?? (delta < 0 ? -1 : layout.cells.length)
  );
}
