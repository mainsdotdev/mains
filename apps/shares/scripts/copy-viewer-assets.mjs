import { copyFile, cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pdfjs = dirname(require.resolve("pdfjs-dist/package.json"));
const output = new URL("../dist-viewer/", import.meta.url);
const pdfOutput = new URL("assets/pdf/", output);
await mkdir(pdfOutput, { recursive: true });
await Promise.all([
  cp(new URL("../public/", import.meta.url), output, { recursive: true }),
  copyFile(new URL("../../desktop/src/renderer/public/icon.ico", import.meta.url), new URL("favicon.ico", output)),
  copyFile(join(pdfjs, "build/pdf.worker.min.mjs"), new URL("worker.mjs", pdfOutput)),
  copyFile(join(pdfjs, "LICENSE"), new URL("LICENSE", pdfOutput)),
  ...["cmaps", "standard_fonts", "wasm", "iccs"].map((directory) =>
    cp(join(pdfjs, directory), new URL(directory, pdfOutput), { recursive: true })),
]);
