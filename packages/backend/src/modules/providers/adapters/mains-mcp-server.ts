// ─────────────────────────────────────────────────────────────
// Mains MCP Stdio Server + IPC Bridge
//
// Exposes the mains tools (RegisterDeliverable, RegisterApp, ...) as a
// stdio-based MCP server that Cursor can discover and spawn.
//
// Architecture:
//   Cursor ACP  ──spawns──▶  temp MCP script (stdin/stdout)
//                                 │ Named pipe / Unix socket IPC
//                                 ▼
//                         Bridge (backend process)
//                                 │
//                                 ▼
//                         mains-tools.core.ts handlers
//
// Each run passes its bridge through ACP session/new or session/load.
// Project and user MCP settings remain owned by Cursor and the user.
// ─────────────────────────────────────────────────────────────

import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import type { MainsToolContext } from "./mains-tools.core";
import type { WorkRunEventHandler } from "../../../../shared/adapter.types";
import type { ModeId } from "@mains/contracts/modes";
import { PROVIDER_IDS, type ProviderId } from "@mains/contracts/provider-ids";
import {
  toMcpToolDefs,
  dispatchMainsTool,
  type McpToolDef,
} from "./mains-tools.registry";

// ─────────────────────────────────────────────────────────────
// Standalone MCP stdio script (written to a temp file at runtime)
// ─────────────────────────────────────────────────────────────

function buildMcpScript(toolDefs: McpToolDef[]): string {
  return `"use strict";
const net = require("net");
const SOCKET_PATH = process.env.MAINS_IPC_SOCKET;
const SOCKET_TOKEN = process.env.MAINS_IPC_TOKEN;
const TOOLS = ${JSON.stringify(toolDefs, null, 2)};

// ── Stdio JSON-RPC transport ──
let stdinBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  let nl;
  while ((nl = stdinBuf.indexOf("\\n")) !== -1) {
    const line = stdinBuf.slice(0, nl).trim();
    stdinBuf = stdinBuf.slice(nl + 1);
    if (line) handleMessage(line);
  }
});
process.stdin.on("end", () => process.exit(0));

function sendResponse(id, result) {
  const msg = JSON.stringify({ jsonrpc: "2.0", id, result });
  process.stdout.write(msg + "\\n");
}
function sendError(id, code, message) {
  const msg = JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
  process.stdout.write(msg + "\\n");
}

// ── Socket IPC for tool dispatch ──
function callBridge(toolName, args) {
  return new Promise((resolve, reject) => {
    const reqId = Math.random().toString(36).slice(2);
    const client = net.createConnection(SOCKET_PATH, () => {
      client.write(JSON.stringify({ id: reqId, token: SOCKET_TOKEN, tool: toolName, args }) + "\\n");
    });
    let buf = "";
    client.on("data", (chunk) => {
      buf += chunk.toString();
      const nl = buf.indexOf("\\n");
      if (nl !== -1) {
        try { resolve(JSON.parse(buf.slice(0, nl))); }
        catch (e) { reject(new Error("Bad bridge response")); }
        client.end();
      }
    });
    client.on("error", (err) => reject(err));
    client.on("close", () => {
      if (!buf.trim()) reject(new Error("Bridge closed without response"));
    });
    const timer = setTimeout(() => { client.destroy(); reject(new Error("Bridge timeout")); }, 60000);
    client.on("close", () => clearTimeout(timer));
  });
}

// ── MCP message handler ──
async function handleMessage(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  const { id, method, params } = msg;

  // Notifications (no id) — just acknowledge
  if (id === undefined || id === null) return;

  switch (method) {
    case "initialize":
      sendResponse(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "mains", version: "1.0.0" },
      });
      break;

    case "tools/list":
      sendResponse(id, { tools: TOOLS });
      break;

    case "tools/call": {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await callBridge(toolName, toolArgs);
        if (result.isError) {
          sendResponse(id, { content: result.content, isError: true });
        } else {
          sendResponse(id, { content: result.content });
        }
      } catch (err) {
        sendResponse(id, {
          content: [{ type: "text", text: "Error: " + (err.message || String(err)) }],
          isError: true,
        });
      }
      break;
    }

    default:
      sendError(id, -32601, "Method not found: " + method);
      break;
  }
}

process.stderr.write("[mains-mcp] Server started, socket: " + SOCKET_PATH + "\\n");
`;
}

// ─────────────────────────────────────────────────────────────
// Find Node.js binary
//
// In packaged Electron apps, `node` may not be on PATH.
// The packaged app disables Electron's RunAsNode fuse. Use a real Node.js
// installation for the bridge and fail explicitly when it is absent.
// ─────────────────────────────────────────────────────────────

interface NodeBinaryInfo {
  command: string;
  extraEnv: Record<string, string>;
}

function findNodeBinary(): NodeBinaryInfo {
  const homedir = os.homedir();

  // 1. Direct `which node` (works in dev mode / terminal-launched apps)
  try {
    const result = execFileSync(process.platform === "win32" ? "where.exe" : "which", ["node"],
      { encoding: "utf-8", timeout: 3000, windowsHide: true })
      .split(/\r?\n/).find(line => line.trim() && fs.existsSync(line.trim()))?.trim();
    if (result && fs.existsSync(result)) {
      return { command: result, extraEnv: {} };
    }
  } catch { /* not found */ }

  // 2. Common absolute paths (brew Intel/ARM)
  const staticCandidates = process.platform === "win32" ? [
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs", "node.exe"),
    ...(process.env.NVM_SYMLINK ? [path.join(process.env.NVM_SYMLINK, "node.exe")] : []),
    path.join(homedir, ".volta", "bin", "node.exe"),
  ] : [
    "/usr/local/bin/node",
    "/opt/homebrew/bin/node",
    "/usr/bin/node",
  ];
  for (const c of staticCandidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return { command: c, extraEnv: {} };
    } catch { /* not here */ }
  }

  // 3. nvm — scan ~/.nvm/versions/node/*/bin/node, pick latest
  try {
    const nvmDir = path.join(homedir, ".nvm", "versions", "node");
    if (fs.existsSync(nvmDir)) {
      const versions = fs.readdirSync(nvmDir)
        .filter((d) => d.startsWith("v"))
        .sort()
        .reverse();
      for (const v of versions) {
        const nodePath = path.join(nvmDir, v, "bin", "node");
        try {
          fs.accessSync(nodePath, fs.constants.X_OK);
          return { command: nodePath, extraEnv: {} };
        } catch { /* not this version */ }
      }
    }
  } catch { /* nvm not installed */ }

  // 4. volta — ~/.volta/bin/node
  try {
    const voltaNode = path.join(homedir, ".volta", "bin", "node");
    fs.accessSync(voltaNode, fs.constants.X_OK);
    return { command: voltaNode, extraEnv: {} };
  } catch { /* not found */ }

  // 5. fnm — ~/.local/share/fnm/node-versions/*/installation/bin/node
  try {
    const fnmDir = path.join(homedir, ".local", "share", "fnm", "node-versions");
    if (fs.existsSync(fnmDir)) {
      const versions = fs.readdirSync(fnmDir).sort().reverse();
      for (const v of versions) {
        const nodePath = path.join(fnmDir, v, "installation", "bin", "node");
        try {
          fs.accessSync(nodePath, fs.constants.X_OK);
          return { command: nodePath, extraEnv: {} };
        } catch { /* not this version */ }
      }
    }
  } catch { /* fnm not installed */ }

  if (!process.versions.electron) return { command: process.execPath, extraEnv: {} };
  throw new Error("Install Node.js and restart Mains to use the provider's MCP tools");
}

// ─────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────

export class MainsMcpStdioServer {
  private socketServer: net.Server | null = null;
  private sockets = new Set<net.Socket>();
  private socketPath: string;
  private scriptPath: string;
  private nodeInfo: NodeBinaryInfo;
  private bridgeToken = crypto.randomBytes(32).toString("hex");
  private onEvent: WorkRunEventHandler | null = null;

  constructor(
    private ctx: MainsToolContext,
    private mode?: ModeId,
    private availability: { provider: ProviderId; scope?: "voice" } = { provider: PROVIDER_IDS.cursor },
  ) {
    const id = crypto.randomUUID();
    const tmpDir = os.tmpdir();
    this.socketPath = process.platform === "win32"
      ? `\\\\.\\pipe\\mains-mcp-${id}`
      : path.join(tmpDir, `mains-mcp-${id}.sock`);
    this.scriptPath = path.join(tmpDir, `mains-mcp-${id}.cjs`);
    this.nodeInfo = findNodeBinary();
  }

  async start(): Promise<void> {
    // 1. Write the MCP script to a temp file (tool list is mode-filtered)
    const tools = toMcpToolDefs(this.mode, this.availability.provider, this.availability.scope);
    const allowed = new Set(tools.map((tool) => tool.name));
    const script = buildMcpScript(tools);
    fs.writeFileSync(this.scriptPath, script, { encoding: "utf8", mode: 0o600 });

    // 2. Start a named pipe on Windows, a Unix socket on other hosts.
    const ctx = this.ctx;
    this.socketServer = net.createServer((conn) => {
      this.sockets.add(conn);
      conn.on("close", () => this.sockets.delete(conn));
      conn.on("error", () => conn.destroy());
      let buf = "";
      let dispatched = false;
      conn.on("data", (chunk) => {
        if (dispatched) return;
        buf += chunk.toString();
        if (buf.length > 128_000) { conn.destroy(); return; }
        const nl = buf.indexOf("\n");
        if (nl === -1) return;
        dispatched = true;

        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);

        let req: { id: string; token?: string; tool: string; args: Record<string, unknown> };
        try {
          req = JSON.parse(line);
        } catch {
          conn.end(JSON.stringify({ id: null, content: [{ type: "text", text: "Parse error" }], isError: true }) + "\n");
          return;
        }
        if (req.token !== this.bridgeToken) {
          conn.end(JSON.stringify({ id: req.id, content: [{ type: "text", text: "Unauthorized bridge request" }], isError: true }) + "\n");
          return;
        }
        if (!allowed.has(req.tool)) {
          conn.end(JSON.stringify({ id: req.id, content: [{ type: "text", text: "Tool is unavailable in this session" }], isError: true }) + "\n");
          return;
        }

        const startedAt = Date.now();
        // Emit tool_call start event
        this.onEvent?.({
          type: "tool_call",
          toolName: req.tool,
          input: req.args,
          startedAt,
          metadata: { phase: "start", source: "mains-mcp" },
        });

        dispatchMainsTool(req.tool, req.args, ctx)
          .then((result) => {
            const outputText = result.content.map((c) => c.text).join("\n");
            // Emit tool_call complete event
            this.onEvent?.({
              type: "tool_call",
              toolName: req.tool,
              input: req.args,
              output: outputText,
              error: result.isError ? outputText : undefined,
              startedAt,
              endedAt: Date.now(),
              metadata: { phase: "complete", source: "mains-mcp" },
            });
            conn.end(JSON.stringify({ id: req.id, content: result.content, isError: result.isError }) + "\n");
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.onEvent?.({
              type: "tool_call",
              toolName: req.tool,
              input: req.args,
              error: msg,
              startedAt,
              endedAt: Date.now(),
              metadata: { phase: "complete", source: "mains-mcp" },
            });
            conn.end(JSON.stringify({ id: req.id, content: [{ type: "text", text: `Error: ${msg}` }], isError: true }) + "\n");
          });
      });
    });

    // Clean up stale socket file if exists
    if (process.platform !== "win32") {
      try { fs.unlinkSync(this.socketPath); } catch { /* doesn't exist */ }
    }

    await new Promise<void>((resolve, reject) => {
      this.socketServer!.listen(this.socketPath, () => resolve());
      this.socketServer!.on("error", reject);
    });
    if (process.platform !== "win32") fs.chmodSync(this.socketPath, 0o600);

  }

  async stop(): Promise<void> {
    const server = this.socketServer;
    this.socketServer = null;
    this.onEvent = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }

    // Clean up temp files
    if (process.platform !== "win32") {
      try { fs.unlinkSync(this.socketPath); } catch { /* ok */ }
    }
    try { fs.unlinkSync(this.scriptPath); } catch { /* ok */ }
  }

  get isRunning(): boolean {
    return this.socketServer !== null && this.socketServer.listening;
  }

  setEventHandler(handler: WorkRunEventHandler | null): void {
    this.onEvent = handler;
  }

  /**
   * Returns the mcpServers config entry for Cursor ACP's session/new.
   */
  get mcpConfig(): {
    name: string;
    command: string;
    args: string[];
    env: Array<{ name: string; value: string }>;
  } {
    const envEntries: Array<{ name: string; value: string }> = [
      { name: "MAINS_IPC_SOCKET", value: this.socketPath },
      { name: "MAINS_IPC_TOKEN", value: this.bridgeToken },
    ];
    for (const [k, v] of Object.entries(this.nodeInfo.extraEnv)) {
      envEntries.push({ name: k, value: v });
    }
    return {
      name: this.availability.scope === "voice" ? "mains_voice" : "mains",
      command: this.nodeInfo.command,
      args: [this.scriptPath],
      env: envEntries,
    };
  }

}
