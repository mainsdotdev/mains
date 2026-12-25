import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { app, nativeImage, nativeTheme, type BrowserWindow } from "electron";
import os from "node:os";
import Database from "better-sqlite3";
import * as pty from "node-pty";
import { rgPath } from "@vscode/ripgrep";
import { ATLAS_COVER_PRESETS } from "@mains/contracts/atlas-covers";
import { SUPPORTED_PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { resolveClaudeRuntime } from "@mains/backend/modules/providers/providers.utils";
import { gitService } from "@mains/backend/modules/git";
import { APP_ICON_IDS, appIconAssetPath } from "../shared/app-icons";
import { isDictationSupported } from "../shared/dictation";

const execFileAsync = promisify(execFile);

/** Runs inside the packaged Electron binary, with its real ABI, ASAR and preload. */
export async function runPackageSmoke(window: BrowserWindow): Promise<void> {
  assert(app.isPackaged, "The smoke check requires a packaged app");
  const vite = path.join(app.getAppPath(), ".vite");
  for (const { file } of ATLAS_COVER_PRESETS) {
    assert(fs.readFileSync(path.join(vite, "build/atlas-covers", file)).length, file);
  }
  // Codex receives the style reference copied out of ASAR into a temporary directory.
  const styleCopy = path.join(app.getPath("userData"), "mains.png");
  await fs.promises.copyFile(path.join(vite, "build/home-card-style/mains.png"), styleCopy);
  assert(fs.statSync(styleCopy).size, "Home Card style reference is empty");
  if (process.platform === "darwin") {
    for (const id of APP_ICON_IDS) {
      for (const appearance of ["light", "dark"] as const) {
        const file = path.join(vite, "renderer", appIconAssetPath(id, appearance));
        assert(!nativeImage.createFromPath(file).isEmpty(), file);
      }
    }
  }

  const database = new Database(":memory:");
  try { assert.equal((database.prepare("SELECT 42 AS value").get() as { value: number }).value, 42); }
  finally { database.close(); }

  const repo = await gitService.initRepo("Git Türkçe smoke", app.getPath("userData"));
  // Serve Git's dumb HTTP protocol on loopback. Git 4 deliberately filters
  // ambient config redirects, so the smoke test uses a real local transport.
  await execFileAsync("git", ["-C", repo.rootPath, "update-server-info"], { windowsHide: true });
  const gitDirectory = path.join(repo.rootPath, ".git");
  const gitServer = createServer((request, response) => {
    const relative = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = path.resolve(gitDirectory, `.${decodeURIComponent(relative)}`);
    if (!file.startsWith(gitDirectory + path.sep)) { response.writeHead(404).end(); return; }
    fs.readFile(file, (error, bytes) => {
      response.writeHead(error ? 404 : 200, { "Content-Type": "application/octet-stream" });
      response.end(error ? undefined : bytes);
    });
  });
  await new Promise<void>((resolve) => gitServer.listen(0, "127.0.0.1", resolve));
  try {
    const address = gitServer.address();
    assert(address && typeof address !== "string");
    const clone = await gitService.cloneRepo(`http://127.0.0.1:${address.port}`, app.getPath("userData"));
    assert.equal(clone.defaultBranch, "main");
    assert(fs.existsSync(path.join(clone.clonedPath, "README.md")));
  } finally {
    gitServer.closeAllConnections();
    await new Promise<void>((resolve) => gitServer.close(() => resolve()));
  }

  await new Promise<void>((resolve, reject) => {
    const windows = process.platform === "win32";
    const terminal = pty.spawn(windows ? "powershell.exe" : "/bin/sh",
      windows ? ["-NoLogo", "-NoProfile", "-Command", "Write-Output 'MAINS_PTY_OK'"] : ["-c", "printf MAINS_PTY_OK"],
      { cwd: app.getPath("userData"), env: process.env as Record<string, string>, cols: 80, rows: 24 });
    let output = "";
    const timer = setTimeout(() => { terminal.kill(); reject(new Error("Packaged PTY timed out")); }, 15_000);
    terminal.onData(data => { output += data; });
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timer);
      if (exitCode === 0 && output.includes("MAINS_PTY_OK")) resolve();
      else reject(new Error(`Packaged PTY failed (${exitCode}): ${output}`));
    });
  });

  const claude = resolveClaudeRuntime();
  assert(claude?.source === "bundled", "Packaged Claude runtime is missing");
  assert((await execFileAsync(claude.path, ["--version"], { timeout: 20_000, windowsHide: true })).stdout.trim());

  const searchFile = path.join(app.getPath("userData"), "Türkçe search.txt");
  fs.writeFileSync(searchFile, "MAINS_SEARCH_OK\n");
  assert((await execFileAsync(rgPath, ["MAINS_SEARCH_OK", searchFile], { timeout: 10_000, windowsHide: true })).stdout.includes("MAINS_SEARCH_OK"));
  const renderer = await window.webContents.executeJavaScript("({ os: window.api.platform.os, hasTransport: !!window.mainTransport, mounted: !!document.getElementById('root')?.childElementCount })");
  assert.equal(renderer.os, process.platform, "Packaged preload OS is missing");
  assert(renderer.hasTransport && renderer.mounted, "Packaged renderer failed to mount");

  // Runs the native helper without opening the microphone.
  if (isDictationSupported(process.platform, process.getSystemVersion())) {
    const languages = await window.webContents.executeJavaScript("window.api.dictation.getLanguages()");
    assert(languages.success, `Packaged dictation helper failed: ${languages.error}`);
  }

  const providerIds = await window.webContents.executeJavaScript(
    "window.api.providers.getAll().then(result => result.data.map(provider => provider.id))",
  );
  assert.deepEqual([...providerIds].sort(), [...SUPPORTED_PROVIDER_IDS].sort());

  // Exercise BlockNote's lazy DOM import from inside the packaged app.
  const page = await window.webContents.executeJavaScript(String.raw`
    (async () => {
      const account = await window.api.account.get();
      if (!account.success) throw new Error(account.error);
      return window.api.atlas.createPage({
        accountId: account.data.id, title: "Atlas smoke", markdown: "# Başlık\n\n**Merhaba**",
      });
    })()
  `);
  assert(page.success, page.error);
  assert.equal(page.data.revision.blocks[0].type, "heading");
  assert.match(page.data.revision.markdown, /\*\*Merhaba\*\*/);

  if (process.platform === "win32") {
    const appearance = {
      light: { translucent: false, backgroundColor: "#f7f7f6" },
      dark: { translucent: true, backgroundColor: "#141414" },
    };
    const previousSource = nativeTheme.themeSource;
    try {
      nativeTheme.themeSource = "dark";
      const result = await window.webContents.executeJavaScript(`window.api.app.setWindowAppearance(${JSON.stringify(appearance)})`);
      assert(result.success, "Packaged window appearance IPC failed");
      const supported = Number(os.release().split(".")[2]) >= 22621;
      // BrowserWindow's getter returns RGB only; its alpha is deliberately
      // omitted. The DWM query below verifies the native Acrylic material.
      assert.equal(window.getBackgroundColor(), supported ? "#000000" : "#141414");
      if (supported) {
        // Read the actual DWM attribute, rather than trusting the JS setter.
        const hwnd = window.getNativeWindowHandle().readBigUInt64LE().toString();
        const script = `Add-Type 'using System; using System.Runtime.InteropServices; public static class MainsDwmSmoke { [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size); }'; $value=0; $status=[MainsDwmSmoke]::DwmGetWindowAttribute([IntPtr]${hwnd},38,[ref]$value,4); if($status -ne 0){throw "DWM query failed: $status"}; Write-Output $value`;
        const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000, windowsHide: true });
        assert.equal(stdout.trim(), "3", "Windows did not enable Acrylic (DWMSBT_TRANSIENTWINDOW)");
      }
      const off = { ...appearance, dark: { ...appearance.dark, translucent: false } };
      assert((await window.webContents.executeJavaScript(`window.api.app.setWindowAppearance(${JSON.stringify(off)})`)).success);
      assert.equal(window.getBackgroundColor(), "#141414", "Disabling Acrylic must restore an opaque surface");
      console.log("Window appearance smoke passed: Acrylic DWM attribute and opaque toggle.");
    } finally {
      nativeTheme.themeSource = previousSource;
    }
  }
}
