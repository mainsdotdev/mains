// Accept only the small, square PNGs produced by the menu renderer.
export function menuImage(value: unknown, size: 32 | 64 = 64) {
  if (typeof value !== "string" || value.length > size * size * 8 || !value.startsWith("iVBORw0KGgoAAAANSUhEUg")) return;
  const header = Buffer.from(value.slice(0, 32), "base64");
  if (header.length === 24 && header.readUInt32BE(16) === size && header.readUInt32BE(20) === size) return value;
  return undefined;
}
