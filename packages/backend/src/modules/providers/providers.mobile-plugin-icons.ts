import { MOBILE_PLUGIN_ICON_BATCH_SIZE, normalizePluginSlug, type MobilePluginIcon } from "@mains/contracts/plugin-icons";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { getBackendRuntime } from "../../runtime/backend-runtime";
import { imageProxyService } from "../imageProxy";
import { decodePluginLogoData, PLUGIN_LOGO_SOURCE_BYTES, resizePluginIcon } from "./plugin-icon-thumbnail";
import { providersService } from "./providers.service";

export async function readMobilePluginIcons(input: unknown, signal?: AbortSignal): Promise<MobilePluginIcon[]> {
  if (!Array.isArray(input) || input.length > MOBILE_PLUGIN_ICON_BATCH_SIZE ||
      !input.every(id => typeof id === "string" && id.length <= 128 && normalizePluginSlug(id))) {
    throw new Error("Invalid plugin icon request");
  }
  const pending = new Set<string>(input.map(normalizePluginSlug));
  if (!pending.size) return [];
  signal?.throwIfAborted();
  const catalog = await providersService.getInstalledPlugins(PROVIDER_IDS.codex);
  signal?.throwIfAborted();

  const matches: Array<Promise<MobilePluginIcon | undefined>> = [];
  for (const { plugins } of catalog.marketplaces) {
    for (const plugin of plugins) {
      const info = plugin.interface;
      if (!plugin.installed || !info) continue;
      const brandColor = /^#?[0-9a-f]{6}$/i.test(info.brandColor ?? "") ? info.brandColor : undefined;
      if (!info.logo && !brandColor) continue;
      const vendorIds = [...new Set([plugin.name, plugin.id.split("@")[0], info.displayName ?? ""].map(normalizePluginSlug))]
        .filter(id => pending.delete(id));
      if (!vendorIds.length) continue;
      // Alternate spellings can refer to the same artwork. Decode once.
      const image = thumbnail(info.logo, signal);
      const label = (info.displayName || plugin.name || vendorIds[0]).slice(0, 128);
      for (const vendorId of vendorIds) {
        matches.push(image.then(imageBase64 => {
          if (!imageBase64 && !brandColor) return undefined;
          const icon: MobilePluginIcon = { vendorId, label };
          if (brandColor) icon.brandColor = brandColor;
          if (imageBase64) icon.imageBase64 = imageBase64;
          return icon;
        }));
      }
      if (!pending.size) break;
    }
    if (!pending.size) break;
  }
  const icons = await Promise.all(matches);
  signal?.throwIfAborted();
  return icons.filter(icon => icon !== undefined);
}

async function thumbnail(logo: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
  if (!logo || !getBackendRuntime().imagePreview) return undefined;
  try {
    const bytes = await logoBytes(logo, signal);
    if (signal?.aborted) return undefined;
    const image = await resizePluginIcon(bytes);
    return image?.bytes.toString("base64");
  } catch {
    // Artwork is optional. The caller can still render the brand color.
  }
  return undefined;
}

async function logoBytes(logo: string, owner?: AbortSignal): Promise<Buffer | undefined> {
  if (/^data:/i.test(logo)) return decodePluginLogoData(logo);
  if (!/^https?:\/\//i.test(logo)) return undefined;

  const timeout = AbortSignal.timeout(6_000);
  const signal = owner ? AbortSignal.any([owner, timeout]) : timeout;
  // The source comes only from the installed catalog, without GitHub credentials.
  const response = await imageProxyService.safeImageFetch(logo, null, signal);
  if (!response.ok || Number(response.headers.get("content-length")) > PLUGIN_LOGO_SOURCE_BYTES) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > PLUGIN_LOGO_SOURCE_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
