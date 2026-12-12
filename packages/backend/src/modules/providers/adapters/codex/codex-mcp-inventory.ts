import { createAsyncResourceLifecycle, type ResourceReadContext } from "../../../../runtime/async-resource-lifecycle";
import type { CodexAppServer } from "./codex-app-server.client";
import type { CodexAppServerParams, CodexAppServerResult } from "./codex-app-server-protocol/rpc";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";

export type McpInventoryFilter = { serverName: string; connectorId?: string } & (
  | { threadId?: never; environmentId?: never }
  | { threadId: string; environmentId?: string }
);
type Params = Pick<CodexAppServerParams<"mcpServerStatus/list">, "serverName" | "connectorId" | "threadId" | "environmentId">;

function requestKey(params: Params) {
  return JSON.stringify([params.threadId, params.environmentId, params.serverName, params.connectorId]);
}

// Cold discovery can wait for remote MCP servers to initialize.
const MCP_DISCOVERY_TIMEOUT_MS = 60_000;

/** Codex accepts both spellings. Conflicting metadata cannot establish ownership. */
export function mcpConnectorId(meta: unknown): string | undefined | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return;
  const { connector_id, connectorId } = meta as Record<string, unknown>;
  const snake = typeof connector_id === "string" ? connector_id.trim() || undefined : undefined;
  const camel = typeof connectorId === "string" ? connectorId.trim() || undefined : undefined;
  if (snake && camel && snake !== camel) return null;
  return snake ?? camel;
}

// Older servers can silently ignore filters. Never mutate a shared full inventory.
function selectInventory(inventory: McpServerStatus[], filter: McpInventoryFilter) {
  const selected = inventory.filter(server => server.name === filter.serverName &&
    (filter.environmentId === undefined || server.environmentId === filter.environmentId));
  if (!filter.connectorId) return selected;
  return selected.map(server => ({
    ...server,
    tools: Object.fromEntries(Object.entries(server.tools ?? {}).filter(([, tool]) =>
      tool && mcpConnectorId(tool._meta) === filter.connectorId)),
  }));
}

function rejectsFilter(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return error.code === -32602 || (error.code === -32600 &&
    /unknown (field|parameter).*(serverName|connectorId|environmentId)/i.test(error.message));
}

async function listPages(server: CodexAppServer, filters: Params, context: ResourceReadContext) {
  const inventory: McpServerStatus[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    context.assertCurrent();
    const page: CodexAppServerResult<"mcpServerStatus/list"> = await server.sendRequest("mcpServerStatus/list", {
      cursor, limit: 100, detail: "toolsAndAuthOnly", ...filters,
    }, MCP_DISCOVERY_TIMEOUT_MS);
    context.assertCurrent();
    inventory.push(...page.data);
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error("Codex returned a repeated MCP inventory cursor.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return inventory;
}

export function createCodexMcpInventory() {
  const support = new WeakMap<CodexAppServer, "server" | "connector">();
  const pending = createAsyncResourceLifecycle<McpServerStatus[]>({ inFlightOnly: true });

  function request(server: CodexAppServer, params: Params): Promise<McpServerStatus[]> {
    return pending.read(requestKey(params), {
      async load(context) {
        try {
          return await listPages(server, params, context);
        } catch (error) {
          context.assertCurrent();
          if (!params.serverName || !rejectsFilter(error)) throw error;
          // Restart at page one. Share the legacy request, retaining the original thread.
          support.delete(server);
          return request(server, params.threadId ? { threadId: params.threadId } : {});
        }
      },
    }).then(snapshot => snapshot.value);
  }

  async function read(server: CodexAppServer, filter?: McpInventoryFilter) {
    if (!filter) return request(server, {});
    const params: Params = filter.threadId ? { threadId: filter.threadId } : {};
    const mode = support.get(server);
    // A broader pending read on this same thread can satisfy a narrower consumer.
    if (mode && !pending.isReading(requestKey(params))) {
      params.serverName = filter.serverName;
      if (mode === "connector") {
        if (filter.environmentId) params.environmentId = filter.environmentId;
        if (filter.connectorId && !pending.isReading(requestKey(params))) params.connectorId = filter.connectorId;
      }
    }
    return selectInventory(await request(server, params), filter);
  }

  return {
    read,
    enable(server: CodexAppServer, mode: "server" | "connector") { support.set(server, mode); },
    supportsNamedReads: (server: CodexAppServer) => support.has(server),
    invalidate: pending.invalidate,
    dispose: pending.dispose,
  };
}
