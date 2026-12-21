import type { McpAppEntrypoint } from "@mains/contracts/mcp-apps";

export const MAX_PINNED_MCP_APPS = 5;

/** A rail preference identifies an app, never an authenticated connection. */
export function mcpAppPinKey(entry: McpAppEntrypoint): string {
  const owner = entry.pluginId ? ["plugin", entry.pluginId]
    : entry.connectorId ? ["connector", entry.connectorId] : ["server", entry.server];
  return JSON.stringify(["mcp-app-pin", 1, ...owner, entry.tool]);
}

/** Resolve old connection ids only from live ownership metadata; retain missing pins. */
export function normalizeMcpAppPins(keys: string[], entries: McpAppEntrypoint[]): string[] {
  return [...new Set(keys.map((key) => {
    const exact = entries.find((entry) => entry.id === key);
    if (exact) return mcpAppPinKey(exact);
    try {
      const legacy: unknown = JSON.parse(key);
      if (!Array.isArray(legacy) || legacy.length !== 4 ||
        typeof legacy[0] !== "string" || typeof legacy[1] !== "string" ||
        !(legacy[2] === null || typeof legacy[2] === "string") ||
        !(legacy[3] === null || typeof legacy[3] === "string")) return key;
      const [server, tool, connector] = legacy;
      const matches = entries.filter((entry) => entry.tool === tool && (connector
        ? entry.connectorId === connector : !entry.connectorId && entry.server === server));
      const candidates = new Set(matches.map(mcpAppPinKey));
      return candidates.size === 1 ? [...candidates][0] : key;
    } catch { return key; }
  }))];
}

export function mcpAppPath(entry: Pick<McpAppEntrypoint, "id">): string {
  // Keep opaque account ids out of React Router's percent/slash decoding.
  const token = btoa(String.fromCharCode(...new TextEncoder().encode(entry.id)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `/apps/${token}`;
}

export function mcpAppId(token: string | undefined): string | undefined {
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) return undefined;
  try {
    const bytes = Uint8Array.from(atob(token.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export type McpAppLaunchIssue =
  | { kind: "unsupported"; message: string; webUrl: string }
  | { kind: "connection"; message: string };

/** Handle confirmed host restrictions and missing accounts before loading a UI. */
export function mcpAppLaunchIssue(app: McpAppEntrypoint | undefined): McpAppLaunchIssue | undefined {
  if (app?.tool.startsWith("figma.")) return {
    kind: "unsupported",
    message: "Figma's design viewer is unavailable in Mains. You can still use the plugin in chat.",
    webUrl: "https://www.figma.com/",
  };
  if (app?.tool.startsWith("tldraw.")) return {
    kind: "unsupported",
    message: "The tldraw canvas is unavailable in Mains. You can still use the plugin in chat.",
    webUrl: "https://www.tldraw.com/",
  };
  if (app?.server !== "codex_apps") return undefined;
  if (app.tool.startsWith("notion.")) return {
    kind: "unsupported",
    message: "Notion's page viewer is not supported in Mains. Open Notion in your browser to view and edit pages. You can still use the plugin in chat.",
    webUrl: "https://app.notion.com/",
  };
  if (app.tool.startsWith("canva.") &&
    (app.linkId === null || app.linkId?.startsWith("synthetic_link::"))) return {
    kind: "connection",
    message: "Your Canva account isn't connected. Reconnect it in Plugins, then reopen the app.",
  };
  return undefined;
}
