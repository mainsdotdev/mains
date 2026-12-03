import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localHtmlRevision, readLocalHtml } from "../browser/browser-preview";
import { htmlAppStore } from "./html-apps.store";

describe("installed HTML app storage", () => {
  let profile: string;
  let root: string;

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), "mains-html-apps-"));
    root = join(profile, "html-apps");
  });

  afterEach(() => {
    rmSync(profile, { recursive: true, force: true });
  });

  it("reopens the approved bytes independently of the source and reuses the id on retry", () => {
    const fileName = "pomodoro.html";
    const path = join(profile, fileName);
    writeFileSync(path, "<h1>Approved Pomodoro</h1>");
    const html = readLocalHtml(path);
    const source = { fileName, html, revision: localHtmlRevision(html) };

    expect(htmlAppStore.list(root)).toEqual([]);
    writeFileSync(path, "<h1>Changed after review</h1>");
    const app = htmlAppStore.install(root, source);
    rmSync(path);

    expect(htmlAppStore.install(root, source).id).toBe(app.id);
    expect(htmlAppStore.list(root)).toEqual([app]);
    expect(htmlAppStore.read(root, app.id).html.toString()).toBe("<h1>Approved Pomodoro</h1>");
  });

  it("ignores unfinished writes and refuses changed installed content", () => {
    mkdirSync(join(root, ".install-incomplete"), { recursive: true });
    expect(htmlAppStore.list(root)).toEqual([]);
    const html = Buffer.from("<h1>App</h1>");
    const app = htmlAppStore.install(root, { fileName: "app.html", html, revision: localHtmlRevision(html) });
    writeFileSync(join(root, app.id, "index.html"), "<h1>Unapproved</h1>");
    expect(() => htmlAppStore.read(root, app.id)).toThrow("installed app files have changed");
    expect(() => htmlAppStore.read(root, "..")).toThrow("Installed app not found");
  });

  it("updates the installed identity and rejects a competing edit from the old version", () => {
    const source = (body: string) => {
      const html = Buffer.from(body);
      return { fileName: "timer.html", html, revision: localHtmlRevision(html) };
    };
    const original = source("<h1>Break · 5 min</h1>");
    const installed = htmlAppStore.install(root, original);
    const target = { appId: installed.id, baseRevision: installed.revision };
    const next = { ...source("<h1>Break · 7 min</h1>"), fileName: "app.html", name: "Agent title" };
    const record = htmlAppStore.update(root, target, next);
    expect(record).toMatchObject({ ...installed, revision: next.revision });
    expect(htmlAppStore.list(root)).toEqual([record]);
    expect(htmlAppStore.read(root, installed.id).html).toEqual(next.html);
    expect(htmlAppStore.update(root, target, next)).toEqual(record);
    expect(readFileSync(join(root, installed.id, "index.html"))).toEqual(original.html);
    expect(() => htmlAppStore.update(root, target, source("<h1>Break · 10 min</h1>"))).toThrow("since the edit began");
  });

  it("keeps the current version readable when the update cannot be stored", () => {
    const html = Buffer.from("<h1>Original</h1>");
    const source = { fileName: "timer.html", html, revision: localHtmlRevision(html) };
    const installed = htmlAppStore.install(root, source);
    const target = { appId: installed.id, baseRevision: installed.revision };
    const newHtml = Buffer.from("<h1>Updated</h1>");
    expect(() => htmlAppStore.update(root, target, { ...source, html: newHtml })).toThrow("reviewed HTML");
    mkdirSync(join(root, installed.id, "revisions", `${localHtmlRevision(newHtml)}.html`), { recursive: true });
    expect(() => htmlAppStore.update(root, target, { ...source, html: newHtml, revision: localHtmlRevision(newHtml) })).toThrow();
    expect(htmlAppStore.read(root, installed.id)).toEqual({ record: installed, html });
  });

  it("preserves appearance and desktop settings across a source update with the same app ID", () => {
    const html = Buffer.from("<h1>Original</h1>");
    const source = { fileName: "timer.html", html, revision: localHtmlRevision(html) };
    const installed = htmlAppStore.install(root, source);
    const icon = "data:image/png;base64,aWNvbg==";
    const windowBounds = { x: -400, y: 50, width: 500, height: 600 };
    htmlAppStore.saveAppearance(root, installed.id, { name: "  My Timer  ", icon, alwaysOnTop: true, notifications: true });
    htmlAppStore.saveWindowBounds(root, installed.id, windowBounds);
    expect(htmlAppStore.install(root, source).id).toBe(installed.id);
    const next = Buffer.from("<h1>Updated</h1>");
    const update = { appId: installed.id, baseRevision: installed.revision };
    const updatedSource = { fileName: "app.html", name: "Updated Timer", html: next, revision: localHtmlRevision(next) };
    htmlAppStore.update(root, update, updatedSource);
    const settings = { name: "My Timer", alwaysOnTop: true, notifications: true, windowBounds };
    expect(htmlAppStore.read(root, installed.id)).toMatchObject({ record: { id: installed.id, icon, ...settings }, html: next });
    expect(htmlAppStore.findForSource(root, source)).toMatchObject({ id: installed.id, icon, originalRevision: source.revision });
    expect(htmlAppStore.findForSource(root, { ...updatedSource, update })).toMatchObject({ id: installed.id, icon });
    expect(htmlAppStore.findForSource(root, updatedSource)).toBeNull();
    htmlAppStore.saveAppearance(root, installed.id, { name: "My Timer", icon: null });
    expect(htmlAppStore.get(root, installed.id)).not.toHaveProperty("icon");
    expect(htmlAppStore.get(root, installed.id)).toMatchObject(settings);
  });

  it("finds the original source of an earlier install that was already updated", () => {
    const html = Buffer.from("<h1>Original</h1>");
    const source = { fileName: "timer.html", html, revision: localHtmlRevision(html) };
    const installed = htmlAppStore.install(root, source);
    const next = Buffer.from("<h1>Updated</h1>");
    const updated = htmlAppStore.update(root, { appId: installed.id, baseRevision: installed.revision }, {
      ...source, html: next, revision: localHtmlRevision(next),
    });
    writeFileSync(join(root, installed.id, "app.json"), JSON.stringify({ ...updated, originalRevision: undefined }));

    expect(htmlAppStore.findForSource(root, source)?.id).toBe(installed.id);
    expect(htmlAppStore.findForSource(root, { ...source, fileName: "unrelated.html" })).toBeNull();
  });
});
