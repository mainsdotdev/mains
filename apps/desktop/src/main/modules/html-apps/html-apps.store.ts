import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Rectangle } from "electron";
import { HTML_APP_MAX_BYTES, isHtmlAppRevision, type HtmlAppUpdateTarget } from "@mains/contracts/html-apps";
import { installedHtmlAppId, isHtmlAppIcon, type HtmlAppAppearance, type InstalledHtmlApp } from "../../../shared/html-apps";
import { localHtmlRevision, readLocalHtml } from "../browser/browser-preview";

export interface AppRecord extends Pick<InstalledHtmlApp, "id" | "name" | "icon" | "alwaysOnTop" | "notifications"> {
  fileName: string;
  revision: string;
  installedAt: number;
  originalName?: string;
  originalRevision?: string;
  versioned?: true;
  windowBounds?: Rectangle;
}

export interface HtmlAppSourceIdentity {
  fileName: string;
  name?: string;
  revision: string;
  update?: HtmlAppUpdateTarget;
}

export interface HtmlAppSource extends HtmlAppSourceIdentity {
  html: Buffer;
}

export function htmlAppSourceName({ name, fileName }: HtmlAppSourceIdentity): string {
  return name ?? (path.parse(fileName).name.trim() || fileName);
}

function matchesSource(record: AppRecord, name: string, fileName: string): boolean {
  return (record.originalName ?? record.name) === name && record.fileName === fileName;
}

function matchesSourceRevision(root: string, record: AppRecord, revision: string): boolean {
  if (record.revision === revision || record.originalRevision === revision) return true;
  if (!record.versioned || record.originalRevision) return false;
  // Earlier installs retain their first approved HTML in index.html.
  try {
    return localHtmlRevision(readLocalHtml(path.join(root, record.id, "index.html"))) === revision;
  } catch {
    return false;
  }
}

function contentPath(dir: string, record: AppRecord): string {
  return record.versioned ? path.join(dir, "revisions", `${record.revision}.html`) : path.join(dir, "index.html");
}

function readWindowBounds(bounds: Rectangle | undefined): Rectangle | undefined {
  if (!bounds) return undefined;
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function readRecord(root: string, id: string): AppRecord | null {
  if (!installedHtmlAppId(id)) return null;
  try {
    const dir = path.join(root, id);
    if (!fs.lstatSync(dir).isDirectory()) return null;
    const record = JSON.parse(fs.readFileSync(path.join(dir, "app.json"), "utf8")) as Partial<AppRecord> | null;
    if (
      record?.id === id &&
      typeof record.name === "string" && record.name.trim() &&
      typeof record.fileName === "string" && record.fileName &&
      isHtmlAppRevision(record.revision) &&
      typeof record.installedAt === "number" && Number.isFinite(record.installedAt) &&
      (record.versioned === undefined || record.versioned === true)
    ) {
      const current: AppRecord = {
        id,
        name: record.name,
        fileName: record.fileName,
        revision: record.revision,
        installedAt: record.installedAt,
        ...(typeof record.originalName === "string" ? { originalName: record.originalName } : {}),
        ...(isHtmlAppRevision(record.originalRevision) ? { originalRevision: record.originalRevision } : {}),
        ...(isHtmlAppIcon(record.icon) ? { icon: record.icon } : {}),
        ...(typeof record.alwaysOnTop === "boolean" ? { alwaysOnTop: record.alwaysOnTop } : {}),
        ...(typeof record.notifications === "boolean" ? { notifications: record.notifications } : {}),
        ...(record.versioned ? { versioned: true } : {}),
      };
      const bounds = readWindowBounds(record.windowBounds);
      if (bounds) current.windowBounds = bounds;
      if (fs.lstatSync(contentPath(dir, current)).isFile()) return current;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return null;
}

function writeRecord(root: string, record: AppRecord): void {
  const dir = path.join(root, record.id);
  const staging = fs.mkdtempSync(path.join(dir, ".settings-"));
  try {
    const manifest = path.join(staging, "app.json");
    fs.writeFileSync(manifest, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(manifest, path.join(dir, "app.json"));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export const htmlAppStore = {
  list(root: string): AppRecord[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return entries.flatMap((entry) => {
      if (!entry.isDirectory()) return [];
      const record = readRecord(root, entry.name);
      return record ? [record] : [];
    }).sort((left, right) => right.installedAt - left.installedAt || left.name.localeCompare(right.name));
  },

  findForSource(root: string, source: HtmlAppSourceIdentity): AppRecord | null {
    if (source.update) return readRecord(root, source.update.appId);
    const name = htmlAppSourceName(source);
    return this.list(root).find((record) =>
      matchesSource(record, name, source.fileName) && matchesSourceRevision(root, record, source.revision),
    ) ?? null;
  },

  install(root: string, source: HtmlAppSource): AppRecord {
    const name = htmlAppSourceName(source);
    const existing = this.list(root).find(
      (record) => matchesSource(record, name, source.fileName) && record.revision === source.revision,
    );
    if (existing) return existing;

    const record: AppRecord = {
      id: randomUUID(),
      name,
      fileName: source.fileName,
      revision: source.revision,
      originalRevision: source.revision,
      installedAt: Date.now(),
    };
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const staging = fs.mkdtempSync(path.join(root, ".install-"));
    try {
      fs.writeFileSync(path.join(staging, "index.html"), source.html, { mode: 0o600 });
      fs.writeFileSync(path.join(staging, "app.json"), JSON.stringify(record), { mode: 0o600 });
      fs.renameSync(staging, path.join(root, record.id));
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    return record;
  },

  get(root: string, id: string): AppRecord {
    const record = readRecord(root, id);
    if (!record) throw new Error("Installed app not found.");
    return record;
  },

  read(root: string, id: string): { record: AppRecord; html: Buffer } {
    const record = this.get(root, id);
    const html = readLocalHtml(contentPath(path.join(root, id), record));
    if (localHtmlRevision(html) !== record.revision) throw new Error("The installed app files have changed.");
    return { record, html };
  },

  saveAppearance(root: string, id: string, appearance: HtmlAppAppearance): AppRecord {
    const current = this.get(root, id);
    const name = appearance.name.trim().replace(/\s+/g, " ");
    if (!name || name.length > 120 || /\p{Cc}/u.test(name)) throw new Error("Enter an app name up to 120 characters.");
    if (appearance.icon !== null && !isHtmlAppIcon(appearance.icon)) throw new Error("Choose an app icon.");
    const record: AppRecord = {
      ...current, name, icon: appearance.icon ?? undefined,
      originalName: current.originalName ?? (name !== current.name ? current.name : undefined),
      ...(appearance.alwaysOnTop !== undefined ? { alwaysOnTop: appearance.alwaysOnTop } : {}),
      ...(appearance.notifications !== undefined ? { notifications: appearance.notifications } : {}),
    };
    writeRecord(root, record);
    return record;
  },

  saveWindowBounds(root: string, id: string, bounds: Rectangle): void {
    const record = readRecord(root, id);
    const windowBounds = readWindowBounds(bounds);
    if (!record || !windowBounds) return;
    const saved = record.windowBounds;
    if (saved && saved.x === bounds.x && saved.y === bounds.y && saved.width === bounds.width && saved.height === bounds.height) return;
    writeRecord(root, { ...record, windowBounds });
  },

  checkUpdate(root: string, target: HtmlAppUpdateTarget, revision: string): AppRecord {
    const record = this.get(root, target.appId);
    if (record.revision !== target.baseRevision && record.revision !== revision) {
      throw new Error("This app has changed since the edit began. Open Edit in chat to work from its current version.");
    }
    return record;
  },

  update(root: string, target: HtmlAppUpdateTarget, source: HtmlAppSource): AppRecord {
    if (!source.html.length || source.html.length > HTML_APP_MAX_BYTES || localHtmlRevision(source.html) !== source.revision) {
      throw new Error("The app update does not match the reviewed HTML.");
    }
    const current = this.checkUpdate(root, target, source.revision);
    if (current.revision === source.revision) return this.read(root, current.id).record;

    const record: AppRecord = { ...current, versioned: true, revision: source.revision };
    const dir = path.join(root, current.id);
    fs.mkdirSync(path.join(dir, "revisions"), { recursive: true, mode: 0o700 });
    const staging = fs.mkdtempSync(path.join(dir, ".update-"));
    try {
      const htmlPath = path.join(staging, "index.html");
      const manifestPath = path.join(staging, "app.json");
      fs.writeFileSync(htmlPath, source.html, { mode: 0o600 });
      fs.writeFileSync(manifestPath, JSON.stringify(record), { mode: 0o600 });
      fs.renameSync(htmlPath, contentPath(dir, record));
      // Point to the new bytes only after they exist at their final path.
      fs.renameSync(manifestPath, path.join(dir, "app.json"));
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    return record;
  },
};
