import type { PDFPageProxy } from "pdfjs-dist";

type Matrix = [number, number, number, number, number, number];
type ImageDataSource = {
  width: number;
  height: number;
  kind?: number;
  data?: Uint8Array | Uint8ClampedArray;
  bitmap?: ImageBitmap;
  originalJpeg?: Uint8Array;
};
type ImageRegion = { x: number; y: number; w: number; h: number };
export type PdfImage = {
  number: number;
  source: string | ImageDataSource;
  matrix: Matrix;
  region?: ImageRegion;
  optionalGroups: unknown[];
};

const identity: Matrix = [1, 0, 0, 1, 0, 0];
const pageImages = new WeakMap<PDFPageProxy, Promise<PdfImage[]>>();

async function readImages(page: PDFPageProxy) {
  const { AnnotationMode, OPS, Util } = await import("pdfjs-dist");
  const { fnArray, argsArray } = await page.getOperatorList({
    annotationMode: AnnotationMode.DISABLE,
  });
  const images: PdfImage[] = [];
  const stack: Matrix[] = [];
  const markedContent: unknown[] = [];
  const groups: boolean[] = [];
  let maskDepth = 0;
  let matrix = identity;
  function add(
    source: PdfImage["source"],
    transform = matrix,
    region?: ImageRegion,
  ) {
    if (maskDepth > 0) return;
    images.push({
      number: images.length + 1,
      source,
      matrix: transform,
      region,
      optionalGroups: markedContent.filter(Boolean),
    });
  }

  for (const [index, op] of fnArray.entries()) {
    const args = argsArray[index];
    switch (op) {
      case OPS.save:
        stack.push(matrix);
        break;
      case OPS.beginGroup: {
        stack.push(matrix);
        const mask = Boolean(args[0]?.smask);
        groups.push(mask);
        if (mask) maskDepth++;
        break;
      }
      case OPS.endGroup:
        if (groups.pop()) maskDepth--;
        matrix = stack.pop() ?? identity;
        break;
      case OPS.beginMarkedContent:
      case OPS.beginMarkedContentProps:
        markedContent.push(args[0] === "OC" ? args[1] : null);
        break;
      case OPS.endMarkedContent:
        markedContent.pop();
        break;
      case OPS.paintFormXObjectBegin:
        stack.push(matrix);
        if (args[0]) matrix = Util.transform(matrix, args[0]) as Matrix;
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        matrix = stack.pop() ?? identity;
        break;
      case OPS.transform:
        matrix = Util.transform(matrix, args) as Matrix;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
        add(args[0]);
        break;
      case OPS.paintImageXObjectRepeat: {
        const [source, sx, sy, positions] = args;
        for (let i = 0; i < positions.length; i += 2) {
          add(
            source,
            Util.transform(matrix, [
              sx,
              0,
              0,
              sy,
              positions[i],
              positions[i + 1],
            ]) as Matrix,
          );
        }
        break;
      }
      case OPS.paintInlineImageXObjectGroup:
        for (const { transform, x, y, w, h } of args[1]) {
          add(args[0], Util.transform(matrix, transform) as Matrix, {
            x,
            y,
            w,
            h,
          });
        }
        break;
    }
  }
  return images;
}

export async function pdfImageAt(
  page: PDFPageProxy,
  x: number,
  y: number,
  isVisible: (group: unknown) => boolean,
) {
  let pending = pageImages.get(page);
  if (!pending) {
    pending = readImages(page).catch((error) => {
      pageImages.delete(page);
      throw error;
    });
    pageImages.set(page, pending);
  }
  const images = await pending;
  for (let i = images.length - 1; i >= 0; i--) {
    const { matrix, optionalGroups } = images[i];
    const [a, b, c, d, e, f] = matrix;
    const det = a * d - b * c;
    if (!det) continue;
    const u = (d * (x - e) - c * (y - f)) / det;
    const v = (a * (y - f) - b * (x - e)) / det;
    if (
      u >= 0 &&
      u <= 1 &&
      v >= 0 &&
      v <= 1 &&
      optionalGroups.every(isVisible)
    ) {
      return images[i];
    }
  }
}

async function resolveImage(page: PDFPageProxy, source: PdfImage["source"]) {
  if (typeof source !== "string") return source;
  const objects = source.startsWith("g_") ? page.commonObjs : page.objs;
  const result = await new Promise<ImageDataSource | null>(
    (resolve, reject) => {
      objects.get(source, resolve, reject);
    },
  );
  if (!result) throw new Error("PDFの画像を読み込めません");
  return result;
}

export async function encodePdfImage(
  page: PDFPageProxy,
  image: PdfImage,
  copy: boolean,
) {
  const source = await resolveImage(page, image.source);
  if (!copy && source.originalJpeg) {
    return { bytes: source.originalJpeg, jpeg: true };
  }
  const { ImageKind } = await import("pdfjs-dist");
  const { width, height, bitmap, data, kind } = source;
  const region = image.region ?? { x: 0, y: 0, w: width, h: height };
  const canvas = document.createElement("canvas");
  canvas.width = region.w;
  canvas.height = region.h;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("PDFの画像を変換できません");
  if (bitmap) {
    context.drawImage(
      bitmap,
      region.x,
      region.y,
      region.w,
      region.h,
      0,
      0,
      region.w,
      region.h,
    );
  } else if (data) {
    const pixels = context.createImageData(region.w, region.h);
    for (let y = 0; y < region.h; y++) {
      for (let x = 0; x < region.w; x++) {
        const offset = 4 * (y * region.w + x);
        const col = x + region.x;
        const row = y + region.y;
        const i = row * width + col;
        if (kind === ImageKind.GRAYSCALE_1BPP) {
          const byte = data[row * Math.ceil(width / 8) + (col >> 3)];
          const value = byte & (128 >> (col & 7)) ? 255 : 0;
          pixels.data.fill(value, offset, offset + 3);
          pixels.data[offset + 3] = 255;
        } else if (kind === ImageKind.RGB_24BPP) {
          pixels.data[offset] = data[i * 3];
          pixels.data[offset + 1] = data[i * 3 + 1];
          pixels.data[offset + 2] = data[i * 3 + 2];
          pixels.data[offset + 3] = 255;
        } else {
          pixels.data.set(data.subarray(i * 4, i * 4 + 4), offset);
        }
      }
    }
    context.putImageData(pixels, 0, 0);
  } else {
    throw new Error("PDFの画像を読み込めません");
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((png) =>
      png ? resolve(png) : reject(new Error("PNGに変換できません")),
    ),
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), jpeg: false };
}

/** Encode without expanding each byte to a JSON number. */
export async function pdfImageBase64(bytes: Uint8Array) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([new Uint8Array(bytes)]));
  });
  return data.slice(data.indexOf(",") + 1);
}
