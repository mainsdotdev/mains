import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCodexMcpApps, discoverMcpAppEntrypoints, installedMcpAppEntrypoints } from "./codex-mcp-apps";
import type { PluginInfo } from "../../../../../shared/adapter.types";
import type { CodexAppServer } from "./codex-app-server.client";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";

function tool(name: string, meta: Record<string, unknown> = {}) {
  return {
    name, inputSchema: { type: "object" },
    _meta: { connector_id: "tldraw", connector_name: "tldraw", link_id: "account-1", ...meta },
  };
}

const inventory = [{
  name: "codex_apps",
  tools: {
    home: tool("tldraw.tldraw_home", {
      ui: { resourceUri: "ui://tldraw/app.html", visibility: ["app"] },
      "openai/ui": { entrypoints: [{ type: "global" }, { type: "thread" }, { type: "file" }] },
    }),
    boards: tool("tldraw._dotcom_boards", { ui: { visibility: ["app"] } }),
    modelOnly: tool("tldraw.exec", { ui: { visibility: ["model"] } }),
    otherAccount: tool("tldraw.private", { link_id: "account-2" }),
    otherApp: tool("figma.read", { connector_id: "figma" }),
  },
}] as unknown as McpServerStatus[];

describe("Codex app extension sessions", () => {
  const sendRequest = vi.fn();
  const server = { sendRequest } as unknown as CodexAppServer;
  const readInventory = vi.fn();
  let threads = 0;

  beforeEach(() => {
    vi.resetAllMocks();
    threads = 0;
    readInventory.mockResolvedValue(inventory);
    sendRequest.mockImplementation(async (method: string, params?: any) => {
      if (method === "thread/start") return { thread: { id: `thread-${++threads}` } };
      if (method === "mcpServer/resource/read") {
        if (params.target && (params.server !== "codex_apps" || !params.target.connectorId?.trim() ||
          (typeof params.target.linkId === "string" && (!params.target.linkId.trim() || params.target.linkId.startsWith("synthetic_link::"))))) {
          throw new Error("target requires codex_apps, a connectorId, and a real linkId or null");
        }
        return {
          contents: [{ uri: "ui://tldraw/app.html", mimeType: "text/html;profile=mcp-app", text: "<main>tldraw</main>" }],
          originCallId: null,
        };
      }
      if (method === "mcpServer/tool/call") return { content: [], structuredContent: { boards: [] } };
      return {};
    });
  });

  function host(list = discoverMcpAppEntrypoints) {
    return createCodexMcpApps({ ensureServer: async () => server, async readCatalog() {
      const statuses = await readInventory();
      return { inventory: statuses, entries: list(statuses) };
    } });
  }

  it("discovers only explicitly declared app entrypoints", () => {
    const apps = discoverMcpAppEntrypoints(inventory);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({
      name: "tldraw", server: "codex_apps", tool: "tldraw.tldraw_home",
      resourceUri: "ui://tldraw/app.html", connectorId: "tldraw", linkId: "account-1",
      entrypoints: ["global", "thread"],
    });
  });

  it("requires installed, enabled plugin ownership and preserves tool icons and titles", () => {
    const source = {
      plugin: { id: "plugin@marketplace", installed: true, enabled: true,
        interface: { composerIcon: "https://example.com/plugin.svg" } } as PluginInfo,
      connectorIds: ["tldraw"], mcpServers: [],
    };
    const entries = discoverMcpAppEntrypoints(inventory);
    expect(installedMcpAppEntrypoints(entries, [source])[0]).toMatchObject({
      pluginId: "plugin@marketplace", icons: [{ src: "https://example.com/plugin.svg" }],
    });
    expect(installedMcpAppEntrypoints(entries, [{ ...source, connectorIds: ["unrelated"] }])).toEqual([]);
    const native = discoverMcpAppEntrypoints([{ ...inventory[0], name: "external" }]);
    expect(installedMcpAppEntrypoints(native, [source])).toEqual([]);
    expect(installedMcpAppEntrypoints(native, [{ ...source, mcpServers: ["external"] }])).toHaveLength(1);
    for (const flags of [{ installed: false }, { enabled: false }]) {
      expect(installedMcpAppEntrypoints(entries, [{ ...source, plugin: { ...source.plugin, ...flags } }])).toEqual([]);
    }
    const status = { ...inventory[0], pluginId: "plugin@marketplace", tools: {
      home: { ...inventory[0].tools.home!, title: "Boards", icons: [{ src: "https://example.com/tool.svg", theme: "dark" }] },
    } } as unknown as McpServerStatus;
    expect(installedMcpAppEntrypoints(discoverMcpAppEntrypoints([status]), [{ ...source, connectorIds: [] }])[0]).toMatchObject({
      name: "Boards", icons: [{ src: "https://example.com/tool.svg", theme: "dark" }, { src: "https://example.com/plugin.svg" }],
    });
  });

  it("preserves SVG logos and their themes alongside raster tool and composer icons", () => {
    const source = {
      plugin: { id: "plugin@marketplace", installed: true, enabled: true,
        interface: { composerIcon: "https://example.com/composer.png", logo: "https://example.com/light.svg",
          logoDark: "https://example.com/dark.svg" } } as PluginInfo,
      connectorIds: ["tldraw"], mcpServers: [],
    };
    const entries = discoverMcpAppEntrypoints(inventory);
    entries[0].icons = [{ src: "https://example.com/tool.png", mimeType: "image/png" }];
    expect(installedMcpAppEntrypoints(entries, [source])[0].icons).toEqual([
      { src: "https://example.com/tool.png", mimeType: "image/png" },
      { src: "https://example.com/composer.png" },
      { src: "https://example.com/light.svg", theme: "light" },
      { src: "https://example.com/dark.svg", theme: "dark" },
    ]);
  });
  it("keeps an opaque SVG URL's MIME type when the plugin repeats it as its logo", () => {
    const entry = discoverMcpAppEntrypoints(inventory)[0];
    entry.icons = [{ src: "https://example.com/asset/123", mimeType: "image/svg+xml" }];
    const source = {
      plugin: { id: "plugin@marketplace", installed: true, enabled: true,
        interface: { logo: "https://example.com/asset/123" } } as PluginInfo,
      connectorIds: ["tldraw"], mcpServers: [],
    };
    expect(installedMcpAppEntrypoints([entry], [source])[0].icons).toEqual(entry.icons);
  });

  it("opens isolated MCP threads without starting model turns and maps bare UI tool names", async () => {
    const apps = host();
    const entry = discoverMcpAppEntrypoints(inventory)[0];
    const first = await apps.open(entry.id);
    const second = await apps.open(entry.id);
    expect(first.id).not.toBe(second.id);
    await apps.callTool(first.id, "_dotcom_boards", { limit: 10 });
    expect(sendRequest).toHaveBeenLastCalledWith("mcpServer/tool/call", {
      threadId: "thread-1", server: "codex_apps", tool: "tldraw._dotcom_boards",
      arguments: { limit: 10 }, _meta: undefined,
    }, 60_000);
    expect(sendRequest).toHaveBeenCalledWith("mcpServer/resource/read", expect.objectContaining({
      connectorId: "tldraw", target: { connectorId: "tldraw", linkId: "account-1" },
    }));
    expect(sendRequest.mock.calls.some(([method]) => method === "turn/start")).toBe(false);
    await apps.close(first.id);
    await expect(apps.callTool(first.id, "_dotcom_boards")).rejects.toThrow("expired");
    await apps.callTool(second.id, "tldraw._dotcom_boards");
    expect(sendRequest.mock.calls.at(-1)?.[1]).toMatchObject({ threadId: "thread-2" });
  });

  it("rejects another connector, account, or model-only tool before sending an RPC", async () => {
    const apps = host();
    const session = await apps.open(discoverMcpAppEntrypoints(inventory)[0].id);
    sendRequest.mockClear();
    for (const name of ["figma.read", "private", "exec", "unknown"]) {
      await expect(apps.callTool(session.id, name)).rejects.toThrow("not available");
    }
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("keeps an app with no account link separate from named accounts and ambiguous connector metadata", async () => {
    const statuses = [{ ...inventory[0], tools: { ...inventory[0].tools,
      home: tool("tldraw.tldraw_home", { ...inventory[0].tools.home!._meta as object,
        connector_id: undefined, connectorId: "tldraw", link_id: undefined }),
      shared: tool("tldraw.shared", { link_id: undefined }),
      conflict: tool("tldraw.conflict", { link_id: undefined, connectorId: "other" }),
    } }] as McpServerStatus[];
    readInventory.mockResolvedValue(statuses);
    const apps = host();
    const [entry] = discoverMcpAppEntrypoints(statuses);
    expect(entry.id).toBe(JSON.stringify(["codex_apps", "tldraw.tldraw_home", "tldraw", null]));
    const session = await apps.open(entry.id);
    await apps.callTool(session.id, "shared");
    await expect(apps.callTool(session.id, "private")).rejects.toThrow("not available");
    await expect(apps.callTool(session.id, "conflict")).rejects.toThrow("not available");
  });

  it("opens a synthetic link without treating it as a real account or granting another account's tools", async () => {
    const linkId = "synthetic_link::tldraw";
    const statuses = [{ ...inventory[0], tools: { ...inventory[0].tools,
      home: tool("tldraw.tldraw_home", { ...inventory[0].tools.home!._meta as object, link_id: linkId }),
      boards: tool("tldraw._dotcom_boards", { ui: { visibility: ["app"] }, link_id: linkId }),
    } }] as McpServerStatus[];
    readInventory.mockResolvedValue(statuses);
    const apps = host();
    const session = await apps.open(discoverMcpAppEntrypoints(statuses)[0].id);
    expect(sendRequest).toHaveBeenCalledWith("mcpServer/resource/read", expect.objectContaining({
      target: { connectorId: "tldraw", linkId: null },
    }));
    await apps.callTool(session.id, "_dotcom_boards");
    await expect(apps.callTool(session.id, "private")).rejects.toThrow("not available");
  });

  it("does not send a hosted app target to a plugin's own MCP server", async () => {
    const statuses = [{ ...inventory[0], name: "plugin-local" }];
    readInventory.mockResolvedValue(statuses);
    await host().open(discoverMcpAppEntrypoints(statuses)[0].id);
    const params = sendRequest.mock.calls.find(([method]) => method === "mcpServer/resource/read")?.[1];
    expect(params.server).toBe("plugin-local");
    expect(params).not.toHaveProperty("target");
  });

  it("validates installed ownership with the same inventory used to scope tools", async () => {
    const listEntrypoints = vi.fn(discoverMcpAppEntrypoints);
    const apps = host(listEntrypoints);
    await apps.open(discoverMcpAppEntrypoints(inventory)[0].id);
    expect(readInventory).toHaveBeenCalledTimes(1);
    expect(listEntrypoints).toHaveBeenCalledWith(inventory);
  });

  it("rechecks installed entrypoints before opening a retained runtime tool", async () => {
    const apps = host(() => []);
    await expect(apps.open(discoverMcpAppEntrypoints(inventory)[0].id)).rejects.toThrow("no longer available");
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("releases a thread when bootstrap fails and invalidates sessions on server shutdown", async () => {
    const apps = host();
    const entry = discoverMcpAppEntrypoints(inventory)[0];
    sendRequest.mockImplementationOnce(async () => ({ thread: { id: "failed-thread" } }))
      .mockImplementationOnce(async () => { throw new Error("resource unavailable"); });
    await expect(apps.open(entry.id)).rejects.toThrow("resource unavailable");
    expect(sendRequest).toHaveBeenLastCalledWith("thread/unsubscribe", { threadId: "failed-thread" });
    const session = await apps.open(entry.id);
    apps.clear();
    await expect(apps.callTool(session.id, "_dotcom_boards")).rejects.toThrow("expired");
  });
});
