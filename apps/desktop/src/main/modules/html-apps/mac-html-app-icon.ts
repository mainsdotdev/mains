import { nativeImage } from "electron";
import { createHash } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, readFileSync } from "node:fs";
import { HTML_APP_ICON_PREFIX, isHtmlAppIcon } from "../../../shared/html-apps";

const SIZE = 256;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
type Color = readonly [red: number, green: number, blue: number];
const PALETTE: readonly Color[] = [
  [38, 95, 154], [84, 66, 163], [28, 112, 105], [158, 73, 65],
  [107, 76, 110], [144, 89, 36], [47, 106, 147], [72, 105, 61],
];

function drawSquare(bitmap: Buffer, left: number, top: number, size: number, radius: number, color: Color) {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(radius - x, x - (size - 1 - radius), 0);
      const dy = Math.max(radius - y, y - (size - 1 - radius), 0);
      const alpha = Math.round(255 * Math.max(0, Math.min(1, radius + 0.5 - Math.hypot(dx, dy))));
      if (!alpha) continue;
      const offset = ((top + y) * SIZE + left + x) * 4;
      bitmap[offset] = color[2];
      bitmap[offset + 1] = color[1];
      bitmap[offset + 2] = color[0];
      bitmap[offset + 3] = alpha;
    }
  }
}

function defaultIconPng(identity: string): Buffer {
  const seed = createHash("sha256").update(identity).digest();
  const bitmap = Buffer.alloc(SIZE * SIZE * 4);
  drawSquare(bitmap, 16, 16, 224, 54, PALETTE[seed[0] % PALETTE.length]);
  for (let tile = 0; tile < 9; tile++) {
    if (tile === 4 || seed[tile + 1] % 2 === 0) {
      drawSquare(bitmap, 67 + (tile % 3) * 44, 67 + Math.floor(tile / 3) * 44, 34, 9, [246, 247, 252]);
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width: SIZE, height: SIZE }).toPNG();
}

export function defaultHtmlAppIcon(identity: string): string {
  return `${HTML_APP_ICON_PREFIX}${defaultIconPng(identity).toString("base64")}`;
}

export function isNormalizedHtmlAppIcon(value: unknown): value is string {
  if (!isHtmlAppIcon(value)) return false;
  const png = Buffer.from(value.slice(HTML_APP_ICON_PREFIX.length), "base64");
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_MAGIC) ||
      png.readUInt32BE(16) !== SIZE || png.readUInt32BE(20) !== SIZE) return false;
  return !nativeImage.createFromBuffer(png).isEmpty();
}

export function readHtmlAppIcon(filePath: string): string {
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let bytes: Buffer;
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_INPUT_BYTES) throw new Error("Choose a PNG or JPEG image up to 8 MB.");
    bytes = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  const isPng = bytes.subarray(0, 8).equals(PNG_MAGIC);
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (bytes.length > MAX_INPUT_BYTES || (!isPng && !isJpeg)) throw new Error("Choose a PNG or JPEG image up to 8 MB.");
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error("Could not read that image.");
  const { width, height } = image.getSize();
  const scale = SIZE / Math.max(width, height);
  const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  const pixels = image.resize(size).toBitmap();
  const bitmap = Buffer.alloc(SIZE * SIZE * 4);
  const left = Math.floor((SIZE - size.width) / 2);
  const top = Math.floor((SIZE - size.height) / 2);
  const rowSize = size.width * 4;
  for (let row = 0; row < size.height; row++) {
    pixels.copy(bitmap, ((top + row) * SIZE + left) * 4, row * rowSize, (row + 1) * rowSize);
  }
  const png = nativeImage.createFromBitmap(bitmap, { width: SIZE, height: SIZE }).toPNG();
  return `${HTML_APP_ICON_PREFIX}${png.toString("base64")}`;
}

export function macHtmlAppIcon(identity: string, icon?: string): Buffer {
  const png = icon ? Buffer.from(icon.slice(HTML_APP_ICON_PREFIX.length), "base64") : defaultIconPng(identity);
  const container = Buffer.alloc(16);
  container.write("icns", 0, "ascii");
  container.writeUInt32BE(png.length + 16, 4);
  container.write("ic08", 8, "ascii"); // PNG representation at 256×256.
  container.writeUInt32BE(png.length + 8, 12);
  return Buffer.concat([container, png]);
}
