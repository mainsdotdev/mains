import { app, type AppShimHost } from "electron";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { HTML_APP_LAUNCH_SWITCH, HTML_APP_SHIM_SWITCH, installedHtmlAppId } from "../../../shared/html-apps";
import type { AppRecord } from "./html-apps.store";
import { macHtmlAppIcon } from "./mac-html-app-icon";

type LauncherApp = Pick<AppRecord, "id" | "name" | "icon" | "originalRevision">;

interface LauncherHost {
  bundlePath: string;
  bundleId?: string;
  args: string[];
  shim?: { loaderPath: string; serverName: string };
}

const LAUNCHER_VERSION = 2;
const LAUNCHER_MARKER = "Contents/Resources/mains-launcher.json";

function quoteForShell(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function launcherScript(host: LauncherHost, id: string): string {
  const args = [...host.args, `--${HTML_APP_LAUNCH_SWITCH}=${id}`].map(quoteForShell).join(" ");
  const launch = `/usr/bin/open -g -n -a ${quoteForShell(host.bundlePath)} --args ${args}`;
  const fallback = host.bundleId
    ? `if /usr/bin/open -g -n -b ${quoteForShell(host.bundleId)} --args ${args}; then exit 0; fi\n`
    : "";
  return `#!/bin/sh
if ${launch}; then exit 0; fi
${fallback}/usr/bin/osascript -e 'display alert "Could not open Mains" message "Open Mains to refresh your installed app launchers." as warning'
exit 1
`;
}

function readMarker(bundle: string): { id?: string; revision?: string; shim?: boolean } | null {
  try {
    if (!fs.lstatSync(bundle).isDirectory()) return null;
    return JSON.parse(fs.readFileSync(path.join(bundle, LAUNCHER_MARKER), "utf8"));
  } catch {
    return null;
  }
}

function entryExists(entry: string): boolean {
  return !!fs.lstatSync(entry, { throwIfNoEntry: false });
}

function findLauncher(root: string, id: string, names: string[]): string | undefined {
  const named = names.find((bundle) => readMarker(bundle)?.id === id);
  if (named || !entryExists(root)) return named;
  // Appearance changes keep the registered bundle path stable for Dock pins.
  const previous = fs.readdirSync(root, { withFileTypes: true }).find((entry) =>
    entry.isDirectory() && entry.name.endsWith(".app") && readMarker(path.join(root, entry.name))?.id === id);
  return previous && path.join(root, previous.name);
}

export function ensureMacHtmlAppLauncher(root: string, installed: LauncherApp, host: LauncherHost): string {
  const id = installedHtmlAppId(installed.id);
  if (!id) throw new Error("Invalid installed app ID");
  const name = installed.name.replace(/\p{Cc}/gu, " ").trim() || "Mains App";
  const filename = Array.from(name.normalize("NFC").replace(/[/:]/g, " ").replace(/^[. ]+/, "").trim())
    .slice(0, 48).join("") || "Mains App";
  const revision = createHash("sha256")
    .update(JSON.stringify([LAUNCHER_VERSION, id, name, installed.icon, host]))
    .update(installed.originalRevision ?? "").digest("hex");
  const iconFile = installed.icon ? `AppIcon-${createHash("sha256").update(installed.icon).digest("hex").slice(0, 12)}.icns` : "AppIcon.icns";
  const paths = [path.join(root, `${filename}.app`), path.join(root, `${filename} (${id.slice(0, 8)}).app`)];
  const existing = findLauncher(root, id, paths);
  if (existing && readMarker(existing)?.revision === revision &&
    entryExists(path.join(existing, "Contents/MacOS/launcher")) &&
    entryExists(path.join(existing, "Contents/Resources", iconFile))) return existing;
  const destination = existing ?? paths.find((bundle) => !entryExists(bundle));
  if (!destination) throw new Error("The macOS launcher name is already in use");

  fs.mkdirSync(root, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(root, ".mains-launcher-"));
  const staging = path.join(temporary, "Launcher.app");
  const backup = path.join(temporary, "Previous.app");
  let preserveBackup = false;
  try {
    fs.mkdirSync(path.join(staging, "Contents/MacOS"), { recursive: true });
    fs.mkdirSync(path.join(staging, "Contents/Resources"));
    const executable = path.join(staging, "Contents/MacOS/launcher");
    if (host.shim) fs.copyFileSync(host.shim.loaderPath, executable);
    else fs.writeFileSync(executable, launcherScript(host, id), { mode: 0o755 });
    fs.writeFileSync(path.join(staging, "Contents/Resources", iconFile), macHtmlAppIcon(installed.originalRevision ?? id, installed.icon));
    fs.writeFileSync(path.join(staging, LAUNCHER_MARKER), JSON.stringify({ id, revision, shim: !!host.shim }));
    const shimKeys = host.shim ? `
  <key>ElectronAppShimHostPath</key><string>${escapeXml(host.bundlePath)}</string>
  <key>ElectronAppShimServerName</key><string>${escapeXml(host.shim.serverName)}</string>
  <key>ElectronAppShimHostArguments</key><array>
    ${[...host.args, `--${HTML_APP_SHIM_SWITCH}`].map((arg) => `<string>${escapeXml(arg)}</string>`).join("\n    ")}
  </array>` : "\n  <key>LSUIElement</key><true/>";
    fs.writeFileSync(path.join(staging, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>launcher</string>
  <key>CFBundleIdentifier</key><string>dev.mains.htmlapp.${host.shim ? "shim." : ""}${id}</string>
  <key>CFBundleName</key><string>${escapeXml(name)}</string>
  <key>CFBundleDisplayName</key><string>${escapeXml(name)}</string>
  <key>CFBundleIconFile</key><string>${iconFile}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>${shimKeys}
</dict>
</plist>
`);
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", staging]);
    if (existing) fs.renameSync(existing, backup);
    try {
      fs.renameSync(staging, destination);
    } catch (error) {
      if (existing) {
        preserveBackup = true;
        fs.renameSync(backup, existing);
        preserveBackup = false;
      }
      throw error;
    }
    return destination;
  } finally {
    if (!preserveBackup) fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function macHostBundle(): string {
  return path.resolve(path.dirname(process.execPath), "../..");
}

export function macHtmlAppShimOptions(): LauncherHost["shim"] {
  if (process.platform !== "darwin" || app.isPackaged || typeof app.startAppShimServer !== "function") return undefined;
  const loaderPath = path.join(macHostBundle(), "Contents/Frameworks/Electron Framework.framework/Helpers/app_shim_loader");
  if (!fs.existsSync(loaderPath)) return undefined;
  const profile = createHash("sha256").update(fs.realpathSync(app.getPath("userData"))).digest("hex").slice(0, 16);
  return { loaderPath, serverName: `mains-html-app-${profile}` };
}

function macHtmlAppLauncherRoot(): string {
  if (!app.isPackaged && process.env.MAINS_DEV_USER_DATA) return path.join(app.getPath("userData"), "Mains Apps");
  return path.join(app.getPath("home"), "Applications", app.isPackaged ? "Mains Apps" : "Mains Dev Apps");
}

function macHtmlAppShimRoot(): string {
  return path.join(app.getPath("userData"), ".html-app-shims");
}

function prepareMacHtmlApp(root: string, installed: LauncherApp, shim?: LauncherHost["shim"]): string {
  const bundlePath = macHostBundle();
  if (!bundlePath.endsWith(".app")) throw new Error("Could not locate the Mains application bundle");
  const args = app.isPackaged ? [] : [app.getAppPath()];
  if (app.isPackaged || process.env.MAINS_DEV_USER_DATA) {
    args.push(`--user-data-dir=${app.getPath("userData")}`);
  }
  return ensureMacHtmlAppLauncher(root, installed, {
    bundlePath, args, shim, ...(app.isPackaged ? { bundleId: "dev.mains.app" } : {}),
  });
}

export function createMacHtmlAppLauncher(installed: LauncherApp): void {
  if (process.platform === "darwin") prepareMacHtmlApp(macHtmlAppLauncherRoot(), installed);
}

// The Finder launcher can start a development host explicitly. Its Dock
// window belongs to the separate shim stored with this profile.
export function createMacHtmlAppShim(installed: LauncherApp, shim: NonNullable<LauncherHost["shim"]>): string {
  return prepareMacHtmlApp(macHtmlAppShimRoot(), installed, shim);
}

export function removeMacHtmlAppLaunchers(id: string): void {
  if (process.platform !== "darwin") return;
  if (!installedHtmlAppId(id)) throw new Error("Invalid installed app ID");
  for (const root of [macHtmlAppLauncherRoot(), macHtmlAppShimRoot()]) {
    if (!entryExists(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith(".app")) continue;
      const bundle = path.join(root, entry.name);
      if (readMarker(bundle)?.id === id) fs.rmSync(bundle, { recursive: true, force: true });
    }
  }
}

export function verifyMacHtmlAppShim(shim: AppShimHost, installedIds: ReadonlySet<string>): string | null {
  try {
    const bundle = fs.realpathSync(shim.bundlePath);
    if (path.dirname(bundle) !== fs.realpathSync(macHtmlAppShimRoot())) return null;
    const marker = readMarker(bundle);
    const id = installedHtmlAppId(marker?.id);
    if (!id || !marker?.shim || !installedIds.has(id)) return null;
    const signature = spawnSync("/usr/bin/codesign", ["--display", "--verbose=4", bundle], { encoding: "utf8" });
    const hash = signature.status === 0 ? /^CDHash=([a-f0-9]{40})$/m.exec(signature.stderr)?.[1] : undefined;
    return hash && shim.satisfiesCodeRequirement(`cdhash H"${hash}"`) ? id : null;
  } catch {
    return null;
  }
}
