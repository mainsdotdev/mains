import type { IdleForkRequest } from "../../../../../shared/adapter.types";

export type ClaudeForkSDK = Pick<typeof import("@anthropic-ai/claude-agent-sdk"),
  "forkSession" | "getSessionMessages" | "importSessionToStore">;

/**
 * An API message id can span several transcript entries. The SDK's fork
 * boundary is the UUID of a particular entry, inclusive. Older Mains reports
 * and inherited replies have the API id but no UUID in this session.
 */
export async function resolveClaudeForkUuid(
  sdk: ClaudeForkSDK,
  reply: NonNullable<IdleForkRequest["claudeReply"]>,
  dir: string | undefined,
  assertCurrent: () => void,
): Promise<string> {
  const matches = new Set<string>();
  function consider(uuid: string | undefined, value: unknown) {
    if (!uuid || (reply.uuid && reply.uuid !== uuid) || !value || typeof value !== "object") return;
    const msg = value as { id?: string; content?: unknown };
    if ((msg.id || uuid) !== reply.messageId) return;
    const content = msg.content;
    if (content === reply.text || (Array.isArray(content) &&
        content.some(block => block?.type === "text" && block.text === reply.text))) matches.add(uuid);
  }

  const current = await sdk.getSessionMessages(reply.sessionId, dir ? { dir } : undefined);
  assertCurrent();
  for (const row of current) {
    if (row.type !== "assistant" || row.parent_tool_use_id || row.parent_agent_id ||
        (row.session_id && row.session_id !== reply.sessionId)) continue;
    consider(row.uuid, row.message);
  }
  // getSessionMessages follows the active chain. Compaction can hide earlier
  // replies. Scan SDK batches in memory without mirroring or retaining the log.
  if (!matches.size && "importSessionToStore" in sdk && sdk.importSessionToStore) {
    await sdk.importSessionToStore(reply.sessionId, {
      async load() { return null; },
      async append(key, rows) {
        assertCurrent();
        if (key.subpath || key.sessionId !== reply.sessionId) return;
        for (const row of rows) {
          if (row.type !== "assistant" || row.isSidechain || row.agentId || row.parentToolUseId ||
              (row.sessionId && row.sessionId !== reply.sessionId)) continue;
          consider(row.uuid, row.message);
        }
      },
    }, { dir, includeSubagents: false });
    assertCurrent();
  }
  if (matches.size !== 1) throw new Error("Could not identify this reply in Claude’s saved session. Select another reply.");
  return [...matches][0];
}
