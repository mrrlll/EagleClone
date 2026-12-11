import { deflateSync } from "node:zlib";

// 37 × 23 baseline RGB JPEG. Keep the original stream as a byte-for-byte oracle.
export const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAXACUDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUH/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AhAS2iAAAAAAAAAAP/9k=",
  "base64",
);

export function embeddedImagesPdf() {
  const stream = (dictionary, bytes) =>
    Buffer.concat([
      Buffer.from(`<< /Length ${bytes.length} ${dictionary} >>\nstream\n`),
      Buffer.from(bytes),
      Buffer.from("\nendstream"),
    ]);
  const xobject = (width, height, extra = "") =>
    `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 ${extra}`;
  const resources =
    "/Resources << /XObject << /J 7 0 R /Color 8 0 R /Alpha 9 0 R >> >>";
  const page = (content, rotate = 0) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 260] /Rotate ${rotate} ${resources} /Contents ${content} 0 R >>`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page(5),
    page(6, 90),
    stream(
      "",
      "q 90 0 0 65 15 168 cm /J Do Q\nq 85 0 0 65 100 168 cm /Color Do Q\nq 65 12 -8 58 203 168 cm /Alpha Do Q",
    ),
    stream("", "q 160 0 0 120 40 55 cm /Color Do Q"),
    stream(xobject(37, 23, "/ColorSpace /DeviceRGB /Filter /DCTDecode"), jpeg),
    stream(
      xobject(19, 13, "/ColorSpace /DeviceRGB /Filter /FlateDecode"),
      deflateSync(
        Buffer.from(
          Array.from({ length: 19 * 13 }, () => [61, 118, 220]).flat(),
        ),
      ),
    ),
    stream(
      xobject(
        17,
        11,
        "/ColorSpace /DeviceRGB /SMask 10 0 R /Filter /FlateDecode",
      ),
      deflateSync(
        Buffer.from(
          Array.from({ length: 17 * 11 }, () => [66, 185, 120]).flat(),
        ),
      ),
    ),
    stream(
      xobject(17, 11, "/ColorSpace /DeviceGray /Filter /FlateDecode"),
      deflateSync(
        Buffer.from(
          Array.from({ length: 17 * 11 }, (_, i) => (i % 17 < 7 ? 0 : 128)),
        ),
      ),
    ),
  ];
  const parts = [Buffer.from("%PDF-1.5\n")];
  const offsets = ["0000000000 65535 f \n"];
  let position = parts[0].length;
  for (const [index, object] of objects.entries()) {
    const part = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      Buffer.from(object),
      Buffer.from("\nendobj\n"),
    ]);
    offsets.push(`${String(position).padStart(10, "0")} 00000 n \n`);
    position += part.length;
    parts.push(part);
  }
  parts.push(
    Buffer.from(
      `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}
