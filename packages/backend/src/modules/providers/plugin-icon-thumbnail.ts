import { getBackendRuntime } from "../../runtime/backend-runtime";

export const PLUGIN_LOGO_SOURCE_BYTES = 512 * 1024;

export function decodePluginLogoData(logo: string): Buffer | undefined {
  if (logo.length > Math.ceil(PLUGIN_LOGO_SOURCE_BYTES / 3) * 4 + 64) return undefined;
  const match = /^data:image\/(?:png|jpe?g|webp|gif|avif|svg\+xml);base64,([a-z0-9+/]+={0,2})$/i.exec(logo);
  if (!match) return undefined;
  const bytes = Buffer.from(match[1], "base64");
  return bytes.length <= PLUGIN_LOGO_SOURCE_BYTES ? bytes : undefined;
}

export async function resizePluginIcon(bytes: Buffer | undefined) {
  if (!bytes?.length) return undefined;
  try {
    const image = await getBackendRuntime().imagePreview?.resize(bytes, 64, true);
    if (image?.bytes.length && image.bytes.length <= 32 * 1024 &&
        image.width >= 1 && image.height >= 1 && Math.max(image.width, image.height) <= 64 &&
        (image.mime === "image/png" || image.mime === "image/jpeg")) return image;
  } catch {
    // A missing host codec or invalid logo leaves artwork optional.
  }
  return undefined;
}
