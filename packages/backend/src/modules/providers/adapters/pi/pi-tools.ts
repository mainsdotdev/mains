import { randomUUID } from "node:crypto";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { DEFAULT_PI_PERMISSION_MODE, type PiPermissionMode } from "@mains/contracts/run-settings";
import type { WorkRunToolPolicy } from "../../../../../shared/adapter.types";
import { cancelPendingRequest, requestToolApproval } from "../../../runs/user-input-broker";
import { dispatchMainsTool, toMcpToolDefs } from "../mains-tools.registry";
import type { MainsToolContext } from "../mains-tools.core";
import type { PiEvent, PiRpc } from "./pi-rpc";

const tools: Record<string, string> = {
  read: "Read", grep: "Grep", find: "Glob", ls: "LS", bash: "Bash", edit: "Edit", write: "Write",
};

export function toolName(name: string): string {
  return Object.prototype.hasOwnProperty.call(tools, name) ? tools[name] : name;
}

export function toolInput(name: string, args: Record<string, unknown>) {
  if (name !== "edit") return args;
  // Pi accepts multiple replacements per file. Show every replacement in the
  // shared approval preview, including clients that only understand Edit.
  const edits = Array.isArray(args.edits) ? args.edits : [args];
  return {
    ...args,
    old_string: edits.map(edit => edit.oldText).join("\n…\n"),
    new_string: edits.map(edit => edit.newText).join("\n…\n"),
  };
}

export const READY = "mains-pi-ready";

// The explicit extension is the only executable resource loaded. Use Pi's
// dialog channel for both pre-execution approvals and registry tool results.
// This keeps Mains tool handlers in the backend and credentials out of files.
export function piTools(
  policy?: WorkRunToolPolicy | null,
  permissionMode: PiPermissionMode = DEFAULT_PI_PERMISSION_MODE,
) {
  function enabled(name: string) {
    const matches = (entry: string) => entry === name || entry === toolName(name);
    return (!policy?.allowedTools || policy.allowedTools.some(matches)) && !policy?.disallowedTools.some(matches);
  }
  const builtins = Object.keys(tools).filter(enabled);
  const registry = toMcpToolDefs("developer", PROVIDER_IDS.pi).filter(tool => enabled(tool.name));
  const names = [...builtins, ...registry.map(tool => tool.name)];
  const source = `
export default function mains(pi) {
  const registry = ${JSON.stringify(registry)};
  const enabled = new Set(${JSON.stringify(names)});
  const fullAccess = ${permissionMode === "full-access"};
  pi.on("tool_call", async ({ toolName, input }, ctx) => {
    if (!enabled.has(toolName)) return { block: true, reason: "Tool disabled for this run" };
    if (fullAccess || ["read", "grep", "find", "ls"].includes(toolName) || registry.some(tool => tool.name === toolName)) return;
    const confirmed = await ctx.ui.confirm(toolName, JSON.stringify(input));
    if (confirmed !== true) return { block: true, reason: "Permission denied by Mains" };
  });
  for (const tool of registry) {
    pi.registerTool({
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      async execute(_id, input, _signal, _update, ctx) {
        const answer = await ctx.ui.input(JSON.stringify({ name: tool.name, input }));
        if (!answer) throw new Error("Mains tool canceled");
        const result = JSON.parse(answer);
        if (result.isError) throw new Error(result.content[0].text);
        return result;
      },
    });
  }
  pi.on("session_start", (_event, ctx) => ctx.ui.notify("${READY}", "info"));
}`;
  return { source, names, registry };
}

export async function handlePiDialog(
  rpc: PiRpc,
  event: Extract<PiEvent, { type: "extension_ui_request" }>,
  context: MainsToolContext & { runId: string },
  enabled: ReturnType<typeof piTools>,
) {
  const { id, method, title } = event;
  if (method === "confirm" && title && enabled.names.includes(title)) {
    const input = JSON.parse(event.message ?? "{}");
    const requestId = "pi-" + randomUUID();
    const cancel = () => cancelPendingRequest(requestId);
    rpc.signal.throwIfAborted();
    rpc.signal.addEventListener("abort", cancel, { once: true });
    try {
      const answer = await requestToolApproval({
        requestId, runId: context.runId,
        kind: "tool_approval", toolName: toolName(title), toolInput: toolInput(title, input),
        suppressAlwaysAllowRule: true, timestamp: Date.now(),
      });
      if (!rpc.signal.aborted) rpc.reply(id, { confirmed: answer.approved });
    } finally {
      rpc.signal.removeEventListener("abort", cancel);
    }
    return;
  }
  if (method === "input" && title) {
    const { name, input } = JSON.parse(title);
    if (enabled.registry.some(tool => tool.name === name)) {
      rpc.signal.throwIfAborted();
      const result = await dispatchMainsTool(name, input, context).catch((error: Error) => ({
        isError: true, content: [{ type: "text", text: error.message }],
      }));
      rpc.reply(id, { value: JSON.stringify(result) });
      return;
    }
  }
  if (["input", "select", "editor", "confirm"].includes(method)) rpc.reply(id, { cancelled: true });
}
