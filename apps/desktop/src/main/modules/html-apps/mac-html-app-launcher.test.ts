import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureMacHtmlAppLauncher, removeMacHtmlAppLaunchers } from "./mac-html-app-launcher";

const { getPath, sign } = vi.hoisted(() => ({ getPath: vi.fn(), sign: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath, isPackaged: false } }));
vi.mock("node:child_process", () => ({ execFileSync: sign }));
vi.mock("./mac-html-app-icon", () => ({ macHtmlAppIcon: () => Buffer.from("icns") }));

describe("macOS installed app launcher", () => {
  const installed = { id: "12345678-1234-4234-8234-1234567890ab", name: "Focus & Break" };
  const host = { bundlePath: "/Applications/Mains's Dev.app", args: ["--user-data-dir=/tmp/Mains profile"] };
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mains-launcher-test-"));
    sign.mockReset();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    getPath.mockReset();
    vi.unstubAllEnvs();
  });

  it("writes a named and signed bundle with the installed ID and the correct profile", () => {
    const bundle = ensureMacHtmlAppLauncher(root, installed, host);
    expect(bundle).toBe(join(root, "Focus & Break.app"));
    expect(readFileSync(join(bundle, "Contents/Info.plist"), "utf8")).toContain("Focus &amp; Break");
    expect(readFileSync(join(bundle, "Contents/Resources/AppIcon.icns"), "utf8")).toBe("icns");
    const executable = readFileSync(join(bundle, "Contents/MacOS/launcher"), "utf8");
    expect(executable).toContain("'/Applications/Mains'\\''s Dev.app'");
    expect(executable).toContain("'--user-data-dir=/tmp/Mains profile'");
    expect(executable).toContain(`'--mains-open-html-app=${installed.id}'`);
    expect(ensureMacHtmlAppLauncher(root, installed, host)).toBe(bundle);
    expect(sign).toHaveBeenCalledOnce();
  });

  it("keeps a user's same-named bundle and refreshes only its own launcher", () => {
    const unrelated = join(root, "Focus & Break.app");
    mkdirSync(unrelated);
    writeFileSync(join(unrelated, "untouched"), "keep");
    const bundle = ensureMacHtmlAppLauncher(root, installed, host);
    expect(bundle).toBe(join(root, "Focus & Break (12345678).app"));

    sign.mockImplementationOnce(() => { throw new Error("Signing failed"); });
    expect(() => ensureMacHtmlAppLauncher(root, installed, { ...host, bundlePath: "/Moved/Mains.app" })).toThrow("Signing failed");
    expect(readFileSync(join(bundle, "Contents/MacOS/launcher"), "utf8")).toContain("Dev.app");
    expect(ensureMacHtmlAppLauncher(root, installed, { ...host, bundlePath: "/Moved/Mains.app" })).toBe(bundle);
    expect(readFileSync(join(bundle, "Contents/MacOS/launcher"), "utf8")).toContain("/Moved/Mains.app");
    expect(readFileSync(join(unrelated, "untouched"), "utf8")).toBe("keep");
  });

  it("refreshes the Dock shim's appearance at its registered path", () => {
    const finderLauncher = ensureMacHtmlAppLauncher(root, installed, host);
    const shimRoot = join(root, ".html-app-shims");
    const loaderPath = join(root, "app_shim_loader");
    writeFileSync(loaderPath, "shim executable", { mode: 0o755 });
    const input = { ...host, shim: { loaderPath, serverName: "mains-dev" } };
    const original = ensureMacHtmlAppLauncher(shimRoot, installed, input);
    const renamed = { ...installed, name: "New timer", icon: "data:image/png;base64,aWNvbg==" };
    const bundle = ensureMacHtmlAppLauncher(shimRoot, renamed, input);

    expect(bundle).toBe(original);
    expect(bundle).not.toBe(finderLauncher);
    const plist = readFileSync(join(bundle, "Contents/Info.plist"), "utf8");
    expect(plist).toContain("New timer");
    expect(plist).toContain("ElectronAppShimHostArguments");
    expect(plist).toContain("mains-html-app-shim");
    expect(plist).toContain("AppIcon-");
    expect(plist).not.toContain("LSUIElement");
    expect(readFileSync(join(bundle, "Contents/MacOS/launcher"), "utf8")).toBe("shim executable");
    expect(plist).toContain(`dev.mains.htmlapp.shim.${installed.id}`);
    expect(ensureMacHtmlAppLauncher(shimRoot, renamed, input)).toBe(original);
    expect(sign).toHaveBeenCalledTimes(3);
  });

  it.runIf(process.platform === "darwin")("removes only the selected app's Finder launcher and Dock shim", () => {
    vi.stubEnv("MAINS_DEV_USER_DATA", root);
    getPath.mockReturnValue(root);
    const launchers = join(root, "Mains Apps");
    const unrelated = join(launchers, `${installed.name}.app`);
    mkdirSync(unrelated, { recursive: true });
    const finder = ensureMacHtmlAppLauncher(launchers, installed, host);
    const other = ensureMacHtmlAppLauncher(launchers, { ...installed, id: "87654321-1234-4234-8234-1234567890ac" }, host);
    const loaderPath = join(root, "app_shim_loader");
    writeFileSync(loaderPath, "shim executable");
    const shim = ensureMacHtmlAppLauncher(join(root, ".html-app-shims"), installed, {
      ...host, shim: { loaderPath, serverName: "mains-dev" },
    });

    removeMacHtmlAppLaunchers(installed.id);
    expect(existsSync(finder)).toBe(false);
    expect(existsSync(shim)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });
});
