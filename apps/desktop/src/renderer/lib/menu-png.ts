export async function renderMenuPng(source: string): Promise<string | undefined> {
  const image = new Image();
  if (!image.decode) return;
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  const size = canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d");
  if (!context) return;
  const scale = size / Math.max(image.naturalWidth, image.naturalHeight);
  const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
  context.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
  return canvas.toDataURL("image/png").split(",")[1];
}
