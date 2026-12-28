// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  delete (window as any).mainTransport;
  delete (window as any).api;
  vi.resetModules();
});

describe("Settings sections", () => {
  it("exposes Atlas as a dedicated settings destination", async () => {
    const { SETTINGS_NAV_GROUPS, getSettingsRouteId, getSettingsSection } = await import("./settings-sections");
    const features = SETTINGS_NAV_GROUPS.find((group) => group.id === "features");
    expect(features?.items.find((item) => item.id === "atlas")?.label).toBe("Atlas");
    expect(getSettingsRouteId("atlas")).toBe("atlas");
    expect(getSettingsSection("atlas").label).toBe("Atlas");
  });
  it("groups macOS settings under App, Features, and Providers", async () => {
    Object.defineProperty(window, "mainTransport", {
      configurable: true,
      value: {},
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { platform: { os: "darwin" } },
    });
    vi.resetModules();

    const { SETTINGS_NAV_GROUPS, getSettingsRouteId, getSettingsSection } = await import(
      "./settings-sections"
    );

    expect(SETTINGS_NAV_GROUPS.map((group) => group.label)).toEqual([
      "App",
      "Features",
      "Providers",
    ]);
    const [app, features] = SETTINGS_NAV_GROUPS;
    expect(app.items.map((item) => item.id)).toEqual([
      "general", "appearance", "backends", "notifications", "shortcuts",
    ]);
    expect(features.items.map((item) => item.id)).toEqual([
      "playbooks", "atlas", "lens", "dashboard", "archive",
    ]);
    expect(getSettingsSection("lens").label).toBe("Lens");
    expect(getSettingsSection("shortcuts").label).toBe("Keyboard Shortcuts");
    expect(getSettingsSection("notifications").label).toBe("Notifications");
    expect(getSettingsSection("backends").label).toBe("Connect");
    expect(getSettingsRouteId("git")).toBe("general");
    expect(getSettingsRouteId("personalization")).toBe("general");
  });

  it("lists every agent provider under the Providers group", async () => {
    vi.resetModules();
    const { SETTINGS_NAV_GROUPS } = await import("./settings-sections");
    const providers = SETTINGS_NAV_GROUPS.find((group) => group.id === "providers");

    expect(providers?.items.map((item) => item.id)).toEqual([
      "claude",
      "codex",
      "cursor",
      "opencode",
      "antigravity",
      "pi",
    ]);
    expect(providers?.items.find((item) => item.id === "antigravity")?.label).toBe("Antigravity");
  });

  it("leaves conversation mode controls out of provider settings search", async () => {
    const { getSearchableSettings } = await import("./lib/settings-search");
    for (const [section, control] of [
      ["codex", "permissions"],
      ["claude", "permission-mode"],
      ["antigravity", "default-permission-mode"],
      ["cursor", "mode"],
      ["opencode", "agent"],
    ] as const) {
      const ids = getSearchableSettings(section).map((item) => item.searchId);
      expect(ids).not.toContain(control);
      expect(ids).toContain("text-generation");
    }
  });

  it("keeps Connections out of the Settings navigation", async () => {
    vi.resetModules();
    const { SETTINGS_NAV_GROUPS } = await import("./settings-sections");

    const ids = SETTINGS_NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id));
    expect(ids).not.toContain("connections");
    expect(ids).not.toContain("bridge");
  });

  it("keeps desktop-only pages out of web navigation", async () => {
    vi.resetModules();
    const { SETTINGS_NAV_GROUPS } = await import("./settings-sections");

    const ids = SETTINGS_NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id));
    expect(ids).not.toContain("lens");
    expect(ids).not.toContain("shortcuts");
    expect(ids).not.toContain("notifications");
  });
});
