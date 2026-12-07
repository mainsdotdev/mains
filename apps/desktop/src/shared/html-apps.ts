import type { PreviewHtmlAppPayload } from "@mains/contracts/html-apps";

export const HTML_APP_SCHEME = "mains-html-app";
export const HTML_APP_LAUNCH_SWITCH = "mains-open-html-app";
export const HTML_APP_SHIM_SWITCH = "mains-html-app-shim";

export const HTML_APP_ICON_PREFIX = "data:image/png;base64,";
// A 256px RGBA PNG stays within this bound after normalization.
const MAX_ICON_URL_LENGTH = 360_000;

export function isHtmlAppIcon(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_ICON_URL_LENGTH &&
    value.startsWith(HTML_APP_ICON_PREFIX) && /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(HTML_APP_ICON_PREFIX.length));
}

export { installedHtmlAppId } from "@mains/contracts/html-apps";

interface HtmlAppDesktopSettings {
  alwaysOnTop?: boolean;
  notifications?: boolean;
}

export interface InstalledHtmlApp extends HtmlAppDesktopSettings {
  id: string;
  name: string;
  icon?: string;
  defaultIcon: string;
}

export type HtmlAppIconTarget = PreviewHtmlAppPayload | { tabId: string };

export interface HtmlAppAppearance extends HtmlAppDesktopSettings {
  name: string;
  icon: string | null;
}
