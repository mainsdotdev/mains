import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodexCapabilities } from "./codex-capabilities";
import { createCodexMcpApps } from "./codex-mcp-apps";
import type { CodexAppServer } from "./codex-app-server.client";

function fixture(marketplacePath: string | null = null, iconUrls: { composerIconUrl?: string; logoUrl?: string; logoUrlDark?: string } = {}) {
  const plugin = { id: "canvas@remote", name: "canvas", remotePluginId: "remote-canvas",
    installed: true, enabled: true, source: { type: "remote" },
    interface: { displayName: "Canvas", composerIconUrl: "https://example.com/canvas.svg", ...iconUrls },
  };
  let owner = "canvas-connector";
  const sendRequest = vi.fn(async (method: string, params?: any, _timeoutMs?: number) => {
    if (method === "experimentalFeature/list") return { data: [{ name: "plugins", enabled: true, stage: "beta" }], nextCursor: null };
    if (method === "mcpServerStatus/list") return { data: [{ name: "codex_apps", pluginId: null, tools: {
      canvas: { name: "canvas.home", title: "Canvas", _meta: {
        connector_id: "canvas-connector", connector_name: "Canvas", link_id: "account-1",
        ui: { resourceUri: "ui://canvas/home" }, "openai/ui": { entrypoints: [{ type: "global" }] },
      } },
    } }], nextCursor: null };
    if (method === "plugin/installed") return { marketplaces: [{ name: "remote", path: marketplacePath, plugins: [plugin] }] };
    if (method === "plugin/read") return { plugin: { summary: plugin, apps: [{ id: owner }], mcpServers: [], skills: [] } };
    if (method === "config/value/write") { plugin.enabled = params.value; return {}; }
    throw new Error(`Unexpected RPC: ${method}`);
  });
  const server = { sendRequest } as unknown as CodexAppServer;
  const capabilities = createCodexCapabilities({ ensureServer: async () => server, getRunningServer: () => server,
    getCliHealth: async () => ({ version: "0.153.0", channel: null, outdated: false, compatibility: "supported" }),
  });
  const apps = createCodexMcpApps({ ensureServer: async () => server,
    readCatalog: capabilities.readMcpAppCatalog, getLaunchTarget: capabilities.getMcpAppLaunchTarget,
  });
  return { plugin, server, apps, sendRequest, capabilities, setOwner: (id: string) => { owner = id; } };
}

describe("installed MCP App discovery", () => {
  afterEach(() => vi.useRealTimers());

  it("narrows a hosted plugin's count but keeps the connector overview complete", async () => {
    const { server, capabilities, sendRequest, plugin } = fixture();
    capabilities.enableMcpFilters(server, "connector");
    const original = sendRequest.getMockImplementation()!;
    sendRequest.mockImplementation(async (method, params) => {
      if (method === "plugin/read") return { plugin: { summary: plugin, apps: [{ id: "canvas-connector" }],
        mcpServers: ["codex_apps"], skills: [] } };
      if (method === "app/installed") return { apps: [{ id: "canvas-connector", enabled: true, callable: true }] } as any;
      if (method === "app/list") return { data: [], nextCursor: null } as any;
      if (method === "mcpServerStatus/list") return { data: [
        { name: "codex_apps", tools: { first: { _meta: { connectorId: "canvas-connector",
          link_accounts: [{ link_id: "one", link_name: "Work" }] } },
          second: { _meta: { connector_id: "calendar" } } } },
        { name: "local", tools: {} },
      ], nextCursor: null } as any;
      return original(method, params);
    });
    const detail = await capabilities.readPlugin("canvas", "/marketplace");
    expect(detail.mcpServerStatuses).toMatchObject([{ name: "codex_apps", toolCount: 1 }]);
    expect(detail.apps[0]?.connectedAccounts).toEqual([{ displayName: "Work" }]);
    const overview = await capabilities.listConnectors();
    expect(overview.mcpServers).toMatchObject([{ name: "codex_apps", toolCount: 2 }, { name: "local", toolCount: 0 }]);
    const base = { cursor: null, limit: 100, detail: "toolsAndAuthOnly" };
    expect(sendRequest.mock.calls.filter(([m]) => m === "mcpServerStatus/list").map(([, p]) => p)).toEqual([
      { ...base, serverName: "codex_apps", connectorId: "canvas-connector" }, base,
    ]);
  });

  it("lists a hosted plugin's accounts once per link and drops them after disconnect", async () => {
    const { server, capabilities, sendRequest } = fixture();
    capabilities.enableMcpFilters(server, "connector");
    const original = sendRequest.getMockImplementation()!;
    const personal = { link_id: "one", link_name: "Primary", profile_email: "me@example.com", profile_id: "private" };
    const work = { link_id: "two", link_name: " Work ", profile_name: "Team" };
    const unrelated = { link_id: "other", profile_email: "other@example.com" };
    let connected = true;
    sendRequest.mockImplementation(async (method, params) => {
      if (method === "app/installed") return { apps: [{ id: "canvas-connector", enabled: true, callable: connected }] } as any;
      if (method === "mcpServerStatus/list") return { data: [
        { name: "codex_apps", tools: {
          view: { _meta: { connector_id: "canvas-connector", link_accounts: [personal, work,
            null, {}, { link_id: "synthetic_link::canvas", link_name: "Unlinked" }, { link_id: "no-profile" }] } },
          edit: { _meta: { connectorId: "canvas-connector", link_accounts: [work, personal] } },
          conflict: { _meta: { connector_id: "canvas-connector", connectorId: "other", link_accounts: [unrelated] } },
          foreign: { _meta: { connector_id: "other", link_accounts: [unrelated] } },
        } },
        { name: "local", tools: { local: { _meta: { connector_id: "canvas-connector", link_accounts: [unrelated] } } } },
      ], nextCursor: null } as any;
      return original(method, params);
    });
    try {
      const detail = await capabilities.readPlugin("canvas", "/marketplace");
      expect(detail.apps[0]?.connectedAccounts).toEqual([
        { displayName: "me@example.com", label: "Primary" }, { displayName: "Team", label: "Work" },
      ]);
      expect(detail.mcpServerStatuses).toEqual([]);
      connected = false;
      expect((await capabilities.readPlugin("canvas", "/marketplace")).apps[0]?.connectedAccounts).toBeUndefined();
      expect(sendRequest.mock.calls.filter(([method]) => method === "mcpServerStatus/list").map(([, params]) => params))
        .toEqual([{ cursor: null, limit: 100, detail: "toolsAndAuthOnly", serverName: "codex_apps", connectorId: "canvas-connector" }]);
    } finally { capabilities.shutdown(); }
  });

  it("keeps the connector status when profiles are unavailable and avoids extra legacy scans", async () => {
    const { server, capabilities, sendRequest } = fixture();
    const original = sendRequest.getMockImplementation()!;
    sendRequest.mockImplementation(async (method, params) => {
      if (method === "app/installed") return { apps: [{ id: "canvas-connector", enabled: true, callable: true }] } as any;
      if (method === "mcpServerStatus/list") throw new Error("Method not found");
      return original(method, params);
    });
    try {
      await capabilities.readPlugin("canvas", "/marketplace");
      expect(sendRequest.mock.calls.some(([method]) => method === "mcpServerStatus/list")).toBe(false);
      capabilities.enableMcpFilters(server, "connector");
      const detail = await capabilities.readPlugin("canvas", "/marketplace");
      expect(detail.apps[0]?.callable).toBe(true);
      expect(detail.apps[0]?.connectedAccounts).toBeUndefined();
      expect(sendRequest.mock.calls.filter(([method]) => method === "mcpServerStatus/list")).toHaveLength(1);
    } finally { capabilities.shutdown(); }
  });

  it("rechecks the inventory when an account changes during launch and closes the unused thread", async () => {
    const { capabilities, server, sendRequest, apps } = fixture();
    capabilities.enableMcpFilters(server, "connector");
    const [entry] = await capabilities.listMcpAppEntrypoints();
    const original = sendRequest.getMockImplementation()!;
    let changed = false;
    sendRequest.mockClear();
    sendRequest.mockImplementation(async (method, params) => {
      if (method === "thread/start") return { thread: { id: "new-app" } } as any;
      if (method === "thread/unsubscribe") return {} as any;
      if (method === "plugin/installed" && !changed) {
        changed = true;
        capabilities.invalidateCatalogs();
      }
      if (method === "mcpServerStatus/list" && changed) return { data: [], nextCursor: null } as any;
      return original(method, params);
    });
    await expect(apps.open(entry.id)).rejects.toThrow("no longer available");
    expect(capabilities.getMcpAppLaunchTarget(server, entry.id)).toBeUndefined();
    expect(sendRequest.mock.calls.filter(([m]) => m === "mcpServerStatus/list")).toHaveLength(2);
    expect(sendRequest.mock.calls.some(([m]) => m === "mcpServer/resource/read" || m === "mcpServer/tool/call")).toBe(false);
    expect(sendRequest).toHaveBeenLastCalledWith("thread/unsubscribe", { threadId: "new-app" });
  });

  it("does not create a thread or trust the fields of a fabricated entrypoint ID", async () => {
    const { capabilities, server, sendRequest, apps } = fixture();
    capabilities.enableMcpFilters(server, "connector");
    await capabilities.listMcpAppEntrypoints();
    sendRequest.mockClear();
    await expect(apps.open(JSON.stringify(["foreign", "tool", "connector", "account", "environment"])))
      .rejects.toThrow("no longer available");
    expect(sendRequest.mock.calls.filter(([m]) => m === "mcpServerStatus/list").map(([, p]) => p))
      .toEqual([{ cursor: null, limit: 100, detail: "toolsAndAuthOnly" }]);
    expect(sendRequest.mock.calls.some(([m]) => m === "thread/start")).toBe(false);
  });

  it("restarts app discovery when plugin ownership is invalidated mid-read", async () => {
    const { capabilities, sendRequest, setOwner } = fixture();
    const original = sendRequest.getMockImplementation()!;
    let finish!: (value: Awaited<ReturnType<typeof original>>) => void;
    let reads = 0;
    sendRequest.mockImplementation((method, params) => {
      if (method === "plugin/read" && ++reads === 1) return new Promise((resolve) => { finish = resolve; });
      return original(method, params);
    });
    try {
      const pending = capabilities.listMcpAppEntrypoints();
      await vi.waitFor(() => expect(reads).toBe(1));
      capabilities.invalidateCatalogs();
      expect(await pending).toMatchObject([{ pluginId: "canvas@remote", connectorId: "canvas-connector" }]);
      expect(sendRequest.mock.calls.filter(([method]) => method === "mcpServerStatus/list")).toHaveLength(2);
      expect(reads).toBe(2);
      // A late response from the old account cannot replace current ownership.
      setOwner("obsolete-connector");
      finish(await original("plugin/read"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(await capabilities.listMcpAppEntrypoints()).toHaveLength(1);
      expect(reads).toBe(2);
    } finally { capabilities.shutdown(); }
  });

  it("shares concurrent inventory requests and discards a failed request before retrying", async () => {
    const { capabilities, sendRequest } = fixture();
    const original = sendRequest.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    sendRequest.mockImplementation(async (method, params) => {
      if (method === "mcpServerStatus/list") await pending;
      return original(method, params);
    });
    const requests = [capabilities.readMcpInventory(), capabilities.readMcpInventory()];
    await vi.waitFor(() => expect(sendRequest.mock.calls.filter(([method]) => method === "mcpServerStatus/list")).toHaveLength(1));
    release();
    const [first, second] = await Promise.all(requests);
    expect(first).toBe(second);
    sendRequest.mockRejectedValueOnce(new Error("MCP startup failed"));
    await expect(capabilities.readMcpInventory()).rejects.toThrow("MCP startup failed");
    await expect(capabilities.readMcpInventory()).resolves.toEqual(first);
  });

  it("allows cold MCP discovery to finish after the ordinary 30 second RPC budget", async () => {
    vi.useFakeTimers();
    const { capabilities, sendRequest } = fixture();
    const original = sendRequest.getMockImplementation()!;
    sendRequest.mockImplementation((method: string, params: any, timeoutMs = 30_000) => {
      if (method !== "mcpServerStatus/list") return original(method, params);
      return new Promise<Awaited<ReturnType<typeof original>>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method} (${timeoutMs}ms)`)), timeoutMs);
        setTimeout(() => { clearTimeout(timer); resolve(original(method, params)); }, 35_000);
      });
    });
    const result = capabilities.listMcpAppEntrypoints().then((entries) => ({ entries }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(35_001);
    expect(await result).toMatchObject({ entries: [expect.objectContaining({ name: "Canvas" })] });
  });

  it("opens an installed extension with one fresh inventory instead of rediscovering it", async () => {
    const { capabilities, sendRequest, apps } = fixture();
    const [entry] = await capabilities.listMcpAppEntrypoints();
    const original = sendRequest.getMockImplementation()!;
    sendRequest.mockImplementation(async (method, params) => {
      if (method === "thread/start") return { thread: { id: "app-thread" } } as any;
      if (method === "mcpServer/resource/read") return { contents: [] } as any;
      if (method === "mcpServer/tool/call") return { content: [] } as any;
      return original(method, params);
    });
    sendRequest.mockClear();
    await apps.open(entry.id);
    expect(sendRequest.mock.calls.filter(([method]) => method === "mcpServerStatus/list")).toHaveLength(1);
  });
  it("verifies connector ownership, caches metadata, and reads current install state on every refresh", async () => {
    const { capabilities, sendRequest, plugin } = fixture();
    expect(await capabilities.listMcpAppEntrypoints()).toMatchObject([{
      pluginId: "canvas@remote", connectorId: "canvas-connector", name: "Canvas",
      icons: [{ src: "https://example.com/canvas.svg" }],
    }]);
    await capabilities.listMcpAppEntrypoints();
    expect(sendRequest.mock.calls.filter(([method]) => method === "plugin/read")).toHaveLength(1);
    expect(sendRequest.mock.calls.filter(([method]) => method === "plugin/installed")).toHaveLength(2);
    plugin.installed = false;
    expect(await capabilities.listMcpAppEntrypoints()).toEqual([]);
  });

  it("does not treat a matching display name as ownership", async () => {
    const { capabilities, setOwner } = fixture();
    setOwner("other-connector");
    expect(await capabilities.listMcpAppEntrypoints()).toEqual([]);
  });

  it("carries remote SVG logo variants through installed-plugin discovery", async () => {
    const { capabilities } = fixture(null, { composerIconUrl: "https://example.com/composer.png",
      logoUrl: "https://example.com/light.svg", logoUrlDark: "https://example.com/dark.svg" });
    expect(await capabilities.listMcpAppEntrypoints()).toMatchObject([{
      icons: [{ src: "https://example.com/composer.png" },
        { src: "https://example.com/light.svg", theme: "light" },
        { src: "https://example.com/dark.svg", theme: "dark" }],
    }]);
  });

  it("rediscovers ownership after enablement changes and finds plugins with unrelated display names", async () => {
    const { capabilities, sendRequest, plugin } = fixture("/tmp/local-marketplace");
    plugin.interface.displayName = "Design toolkit";
    expect(await capabilities.listMcpAppEntrypoints()).toHaveLength(1);
    await capabilities.setPluginEnabled(plugin.id, false);
    expect(await capabilities.listMcpAppEntrypoints()).toEqual([]);
    await capabilities.setPluginEnabled(plugin.id, true);
    expect(await capabilities.listMcpAppEntrypoints()).toHaveLength(1);
    expect(sendRequest.mock.calls.filter(([method]) => method === "plugin/read")).toHaveLength(2);
  });
});
