import { cp, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const target = resolve(root, "public/pdf-assets");
await mkdir(target, { recursive: true });
for (const folder of ["cmaps", "standard_fonts", "wasm"])
  await cp(
    resolve(root, "node_modules/pdfjs-dist", folder),
    resolve(target, folder),
    { recursive: true },
  );
await cp(
  resolve(root, "node_modules/pdfjs-dist/LICENSE"),
  resolve(target, "LICENSE"),
);
