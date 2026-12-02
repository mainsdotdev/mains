import type { ConnectorMcpServerInfo, ConnectorRuntimeStatus } from "../../../../../shared/adapter.types";
import { decodePluginLogoData } from "../../plugin-icon-thumbnail";
import { providerLoginCommand } from "../../providers.utils";

interface PluginMcpServer {
  name?: unknown;
  source?: unknown;
  status?: unknown;
  config?: { type?: unknown; headers?: Record<string, unknown> };
  serverInfo?: { title?: unknown; icons?: unknown };
  tools?: unknown[];
}

export interface ClaudePluginMcpSnapshot {
  plugins: Array<{ name: string; source?: string }>;
  mcpServers: unknown[];
}

/** The CLI's spelling for an MCP tool in a tool_use block or control call. */
export function mcpToolWireName(server: string, tool: string): string {
  const normalize = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `mcp__${normalize(server)}__${normalize(tool)}`;
}

export function parseMcpUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function runtimeStatus(status: unknown): ConnectorRuntimeStatus | null {
  switch (status) {
    case "connected": return "connected";
    case "needs-auth": return "authenticationRequired";
    case "pending": return "starting";
    case "failed": return "failed";
    case "disabled": return "disabled";
    default: return null;
  }
}

function serverIcon(icons: unknown): string | undefined {
  if (!Array.isArray(icons)) return undefined;
  for (const icon of icons) {
    const src: unknown = icon?.src;
    if (typeof src !== "string") continue;
    if (src.startsWith("data:") && decodePluginLogoData(src)) return src;
    if (src.length > 2048) continue;
    const url = parseMcpUrl(src);
    if (url?.protocol === "https:" && !url.username && !url.password) return url.href;
  }
  return undefined;
}

/** Runtime names omit the marketplace. Recover ownership from the loaded
 * plugin inventory before projecting a status or offering sign-in. */
export function mapClaudePluginMcp(
  snapshot: ClaudePluginMcpSnapshot,
  binary: string,
  cwd: string,
): Map<string, ConnectorMcpServerInfo[]> {
  const owners = new Map<string, string | null>();
  for (const { name, source } of snapshot.plugins) {
    if (!source) continue;
    const prefix = "plugin:" + name;
    owners.set(prefix, owners.has(prefix) && owners.get(prefix) !== source ? null : source);
  }

  const result = new Map<string, ConnectorMcpServerInfo[]>();
  for (const server of snapshot.mcpServers as PluginMcpServer[]) {
    if (server?.source !== "plugin" || typeof server.name !== "string") continue;
    const separator = server.name.indexOf(":", "plugin:".length);
    if (separator === -1) continue;
    const pluginId = owners.get(server.name.slice(0, separator));
    if (!pluginId) continue;

    const status = runtimeStatus(server.status);
    const remote = server.config?.type === "http" || server.config?.type === "sse";
    const hasAuthorizationHeader = Object.keys(server.config?.headers ?? {})
      .some((header) => header.toLowerCase() === "authorization");
    const canLogin = status === "authenticationRequired" && remote && !hasAuthorizationHeader &&
      server.name.length <= 512 && !/[\p{Cc}]/u.test(server.name);
    const title = typeof server.serverInfo?.title === "string" ? server.serverInfo.title : server.name.slice(separator + 1);
    const row: ConnectorMcpServerInfo = {
      name: server.name,
      pluginId,
      runtimeStatus: status,
      authStatus: status === "authenticationRequired" ? "notLoggedIn" : "unknown",
      title: title.slice(0, 160),
      iconUrl: serverIcon(server.serverInfo?.icons),
      toolCount: Array.isArray(server.tools) ? server.tools.length : 0,
    };
    if (canLogin) {
      const command = providerLoginCommand(binary, ["mcp", "login", server.name]);
      // Exiting the temporary shell lets the view refresh after native sign-in
      // and retain output if the provider reports an error.
      row.terminalLogin = { command: command + (process.platform === "win32" ? "; exit $LASTEXITCODE" : "; exit"), cwd };
    }
    const rows = result.get(pluginId);
    if (rows) rows.push(row);
    else result.set(pluginId, [row]);
  }
  return result;
}
