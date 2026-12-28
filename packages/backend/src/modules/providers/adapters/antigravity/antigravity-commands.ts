import type { CommandInfo } from "../../../../../shared/adapter.types";
import { awaitResourceResult } from "../../../../runtime/async-resource-lifecycle";
import type { AcpRuntimeScope } from "../acp/acp-lifecycle";

export function observeAntigravityCommands(scope: AcpRuntimeScope) {
  const snapshots = new Map<string, CommandInfo[]>();
  let receive: ((id: string) => void) | undefined;
  const stop = scope.listen((method, params) => {
    if (method !== "session/update") return;
    const body = params as { sessionId?: unknown; update?: { sessionUpdate?: unknown; availableCommands?: unknown } } | null;
    if (typeof body?.sessionId !== "string" || body.update?.sessionUpdate !== "available_commands_update" ||
        !Array.isArray(body.update.availableCommands)) return;
    const commands = new Map<string, CommandInfo>();
    for (const entry of body.update.availableCommands) {
      const name = typeof entry?.name === "string" ? entry.name.trim() : "";
      if (!name || commands.has(name)) continue;
      commands.set(name, {
        name,
        description: typeof entry.description === "string" ? entry.description.trim() || undefined : undefined,
        argumentHint: typeof entry.input?.hint === "string" ? entry.input.hint.trim() || undefined : undefined,
        userFacing: true,
      });
    }
    snapshots.set(body.sessionId, [...commands.values()]);
    receive?.(body.sessionId);
  });

  return {
    stop,
    async read(sessionId: string, signal: AbortSignal): Promise<CommandInfo[]> {
      signal.throwIfAborted();
      const snapshot = snapshots.get(sessionId);
      if (snapshot) return snapshot;
      const incoming = new Promise<CommandInfo[]>((resolve) => {
        receive = (id) => { if (id === sessionId) resolve(snapshots.get(id)!); };
      });
      try {
        return await awaitResourceResult(incoming, AbortSignal.any([signal, AbortSignal.timeout(1_500)]));
      } catch {
        signal.throwIfAborted();
        return [];
      } finally {
        receive = undefined;
      }
    },
  };
}
