import { describe, expect, it, vi } from "vitest";
import type { CodexAppServer } from "./codex-app-server.client";
import { createCodexMcpInventory } from "./codex-mcp-inventory";

const base = { cursor: null, limit: 100, detail: "toolsAndAuthOnly" };
const target = { serverName: "apps", connectorId: "canvas" };
const thread = { ...target, threadId: "thread-a", environmentId: "local" };
const tools = {
  home: { name: "home", _meta: { connector_id: "canvas" } },
  list: { name: "list", _meta: { connectorId: "canvas" } },
  unrelated: { name: "other", _meta: { connector_id: "calendar" } },
  conflict: { name: "ambiguous", _meta: { connector_id: "calendar", connectorId: "canvas" } },
  unowned: { name: "plain" },
};
const status = { name: target.serverName, environmentId: "local", tools, authStatus: "oAuth" };
const page = { data: [status, { ...status, name: "other" }], nextCursor: null };
function fixture(mode?: "server" | "connector") {
  const sendRequest = vi.fn().mockResolvedValue(page);
  const server = { sendRequest } as unknown as CodexAppServer;
  const inventory = createCodexMcpInventory();
  if (mode) inventory.enable(server, mode);
  return { server, inventory, sendRequest, calls: () => sendRequest.mock.calls.map(([, params]) => params) };
}

describe("MCP inventory filtering", () => {
  it.each([
    [undefined, {}], ["server", { serverName: "apps" }], ["connector", target],
  ] as const)("projects server and connector locally with %s support, including ignored filters", async (mode, scope) => {
    const { server, inventory, calls } = fixture(mode);
    const entries = await inventory.read(server, target);
    expect(entries).toEqual([{ ...status, tools: { home: tools.home, list: tools.list } }]);
    expect(calls()).toEqual([{ ...base, ...scope }]);
    expect((await inventory.read(server, { ...target, connectorId: "missing" }))[0]).toEqual({ ...status, tools: {} });
    expect((await inventory.read(server, { serverName: "apps" }))[0].tools).toEqual(tools);
    expect(await inventory.read(server)).toEqual(page.data);
  });

  it("retains every filter across empty pages and ignores a different registration with the same name", async () => {
    const { server, inventory, sendRequest, calls } = fixture("connector");
    sendRequest.mockResolvedValueOnce({ data: [], nextCursor: "next" }).mockResolvedValueOnce({
      data: [{ ...status, environmentId: "remote" }, { ...status, environmentId: null }, status], nextCursor: null,
    });
    const result = await inventory.read(server, thread);
    expect(result.map(s => s.environmentId)).toEqual(["local"]);
    expect(calls()).toEqual([{ ...base, ...thread }, { ...base, ...thread, cursor: "next" }]);
    expect(sendRequest).toHaveBeenLastCalledWith("mcpServerStatus/list", expect.anything(), 60_000);
  });

  it("joins identical reads and broader pending reads without changing their data or keeping settled values", async () => {
    const { server, inventory, calls } = fixture("connector");
    const [all, named, filtered] = await Promise.all([
      inventory.read(server), inventory.read(server, { serverName: "apps" }), inventory.read(server, target),
    ]);
    expect(calls()).toEqual([base]);
    expect(all).toEqual(page.data);
    expect(named).toEqual([status]);
    expect(Object.keys(filtered[0].tools)).toEqual(["home", "list"]);
    await Promise.all([inventory.read(server, { serverName: "apps" }), inventory.read(server, target)]);
    await Promise.all([inventory.read(server, target), inventory.read(server, target)]);
    expect(calls()).toEqual([base, { ...base, serverName: "apps" }, { ...base, ...target }]);
  });

  it("does not use a narrow read for an overview, a different connector, server, thread or environment", async () => {
    const { server, inventory, calls } = fixture("connector");
    const scopes = [thread, { ...thread, environmentId: "remote" }, { ...thread, threadId: "thread-b" },
      { ...thread, connectorId: "calendar" }, { ...thread, serverName: "other" }, target, undefined];
    const results = await Promise.all(scopes.map(scope => inventory.read(server, scope)));
    expect(calls()).toEqual(scopes.map(scope => ({ ...base, ...scope })));
    expect(results[1]).toEqual([]);
    expect(Object.keys(results[3][0].tools)).toEqual(["unrelated"]);
    expect(results.at(-1)).toEqual(page.data);
  });

  it.each([[-32602, "Invalid params"], [-32600, "unknown field `connectorId`"]])(
    "discards partial pages and retries a rejected filter once on its original thread (%i)", async (code, message) => {
      const { server, inventory, sendRequest, calls } = fixture("connector");
      sendRequest.mockResolvedValueOnce({ data: [status], nextCursor: "again" })
        .mockRejectedValueOnce(Object.assign(new Error(String(message)), { code }));
      expect(await inventory.read(server, thread)).toHaveLength(1);
      expect(inventory.supportsNamedReads(server)).toBe(false);
      await inventory.read(server, target);
      const replacement = { sendRequest } as unknown as CodexAppServer;
      inventory.enable(replacement, "connector");
      await inventory.read(replacement, target);
      expect(calls()).toEqual([{ ...base, ...thread }, { ...base, ...thread, cursor: "again" },
        { ...base, threadId: thread.threadId }, base, { ...base, ...target }]);
    },
  );

  it.each([[-32600, "Authentication required"], [-32001, "Disconnected"], [-32601, "Method not found"]])(
    "does not widen scope or retry on %s", async (code, message) => {
      const { server, inventory, sendRequest } = fixture("connector");
      const error = Object.assign(new Error(String(message)), { code });
      sendRequest.mockRejectedValueOnce(error);
      await expect(inventory.read(server, target)).rejects.toBe(error);
      expect(sendRequest).toHaveBeenCalledOnce();
      expect(inventory.supportsNamedReads(server)).toBe(true);
    },
  );

  it("never turns a retired read into a fallback or poisons the next lookup", async () => {
    const { server, inventory, sendRequest } = fixture("connector");
    let reject!: (error: Error) => void;
    sendRequest.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const stale = expect(inventory.read(server, thread)).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(sendRequest).toHaveBeenCalledOnce());
    inventory.invalidate();
    reject(Object.assign(new Error("Invalid params"), { code: -32602 }));
    await stale;
    await inventory.read(server, thread);
    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(sendRequest).toHaveBeenLastCalledWith("mcpServerStatus/list", { ...base, ...thread }, 60_000);
  });
});
