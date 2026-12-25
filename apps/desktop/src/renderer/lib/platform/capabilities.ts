import { isElectron } from "./platform";
import { getRuntimeOS } from "../../../shared/runtime-platform";

/**
 * Feature availability per platform. Gate UI on capabilities ("can I do X?")
 * rather than on the platform ("am I web?") — components shouldn't care *why* a
 * feature is missing, only *whether* it's there. Platform → capability mapping
 * lives here, in one place.
 */
export interface Capabilities {
  /** Open a URL externally (native shell, or a new browser tab on web). */
  openExternal: boolean;
  /** Reveal a file in Finder. */
  revealInFolder: boolean;
  /** Open a file with a chosen native app (macOS). */
  openWithApp: boolean;
  /** Embedded BrowserView panel. */
  embeddedBrowser: boolean;
  /** Native dialogs (e.g. directory picker). */
  nativeDialogs: boolean;
  /** Signed local-file images (mains-localimg). */
  localImages: boolean;
  /** App auto-update. */
  autoUpdate: boolean;
  /** Window chrome controls (fullscreen, menu-bar icon). */
  windowChrome: boolean;
  /** The macOS traffic lights share the renderer header. */
  macWindowChrome: boolean;
  /** Native Windows buttons over the client-drawn title bar. */
  windowsWindowChrome: boolean;
  /** Native Dock icon customization. */
  dockIcon: boolean;
  /** Keep the host machine awake during runs (local power management). */
  preventSleep: boolean;
  /** OS notifications fired on the host machine. */
  nativeNotifications: boolean;
  /** macOS global front-window capture into composer context. */
  appshots: boolean;
  /** On-device speech-to-text in the composer (macOS 26 or later). */
  dictation: boolean;
  /** Interactive terminal (works over WS too). */
  terminal: boolean;
  /** Native sandbox host for plugin-provided app extensions. */
  mcpAppExtensions: boolean;
}

const ELECTRON: Capabilities = {
  openExternal: true,
  revealInFolder: true,
  openWithApp: true,
  embeddedBrowser: true,
  nativeDialogs: true,
  localImages: true,
  autoUpdate: true,
  windowChrome: true,
  macWindowChrome: true,
  windowsWindowChrome: false,
  dockIcon: true,
  preventSleep: true,
  nativeNotifications: true,
  appshots: true,
  dictation: true,
  terminal: true,
  mcpAppExtensions: true,
};

const WEB: Capabilities = {
  openExternal: true, // window.open
  revealInFolder: false,
  openWithApp: false,
  embeddedBrowser: false,
  nativeDialogs: false,
  localImages: true, // served over HTTP at /__localimg + /__localdoc
  autoUpdate: false,
  windowChrome: false,
  macWindowChrome: false,
  windowsWindowChrome: false,
  dockIcon: false,
  preventSleep: false,
  nativeNotifications: false,
  appshots: false,
  dictation: false,
  terminal: true, // runs on the backend, streamed over WS
  mcpAppExtensions: false,
};

export function getCapabilities(electron: boolean, os: string, dictation = false): Capabilities {
  if (!electron) return { ...WEB };
  const mac = os === "darwin";
  return { ...ELECTRON, openWithApp: mac, appshots: mac, dictation, macWindowChrome: mac, windowsWindowChrome: os === "win32", dockIcon: mac,
    // Windows beta upgrades use the installer while its release feed is validated.
    autoUpdate: mac };
}

export const capabilities = getCapabilities(
  isElectron,
  getRuntimeOS(),
  // The preload omits the bridge where the OS has no speech models.
  isElectron && !!window.api?.dictation,
);
