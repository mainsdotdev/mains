import { homedir } from "node:os";
import type { CodexHook, CodexHookCatalog, SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";
import type { CodexAppServer } from "./codex-app-server.client";
import type { HookMetadata } from "./codex-app-server-protocol/generated/v2/HookMetadata";

function hookHandler(hook: HookMetadata): CodexHook["handler"] {
  switch (hook.handlerType) {
    case "command":
      return { type: "command", command: hook.command, background: hook.async };
    case "mcpTool":
      return { type: "mcpTool", server: hook.server, tool: hook.tool };
    default:
      return { type: hook.handlerType };
  }
}

function projectHook(hook: HookMetadata): CodexHook {
  const timeout = Number(hook.timeoutSec);
  return {
    key: hook.key,
    revision: hook.currentHash,
    eventName: hook.eventName,
    statusMessage: hook.statusMessage,
    source: hook.source,
    sourcePath: hook.sourcePath,
    pluginId: hook.pluginId,
    matcher: hook.matcher,
    timeoutSeconds: Number.isFinite(timeout) ? timeout : null,
    enabled: hook.enabled,
    managed: hook.isManaged || hook.trustStatus === "managed",
    trustStatus: hook.trustStatus,
    handler: hookHandler(hook),
  };
}

export async function listCodexHooks(server: CodexAppServer, cwd = homedir()): Promise<CodexHookCatalog> {
  try {
    const { data: [entry] } = await server.sendRequest("hooks/list", { cwds: [cwd] });
    if (!entry) throw new Error("Codex returned no hook inventory for this scope.");
    return {
      supported: true,
      hooks: entry.hooks.map(projectHook),
      notices: [...entry.warnings, ...entry.errors.map(({ path, message }) => `${path} · ${message}`)],
    };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === -32601) {
      return { supported: false, hooks: [], notices: [] };
    }
    throw error;
  }
}

export async function setCodexHookEnabled(
  server: CodexAppServer,
  input: SetCodexHookEnabledInput,
  cwd?: string,
): Promise<void> {
  const catalog = await listCodexHooks(server, cwd);
  if (!catalog.supported) throw new Error("Update Codex CLI to manage hooks.");
  const hook = catalog.hooks.find(({ key }) => key === input.key);
  if (!hook || hook.revision !== input.revision) throw new Error("This hook changed. Refresh the hook list and try again.");
  if (hook.managed) throw new Error("This hook is managed by your organization.");
  if (hook.enabled === input.enabled) return;

  // Merge only the enable flag. Codex owns the hook key, trust records and config file.
  const result = await server.sendRequest("config/batchWrite", {
    edits: [{ keyPath: "hooks.state", value: { [hook.key]: { enabled: input.enabled } }, mergeStrategy: "upsert" }],
    reloadUserConfig: true,
  });
  if (result.status === "okOverridden") throw new Error("A higher-priority Codex setting overrides this change.");
}
