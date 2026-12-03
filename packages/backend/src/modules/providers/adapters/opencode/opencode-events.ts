export {
  commandsFromUpdate,
  currentModelIdFromConfigOptions,
  effortLevelsFromConfigOptions,
  finishAcpTurn as finishOpenCodeTurn,
  mapStopReasonToOutcome,
  modelsFromConfigOptions,
  projectSessionUpdate,
  selectPermissionOption,
  type AcpConfigOption,
  type AcpPermissionOption,
  type AcpTurnProjection as OpenCodeTurnProjection,
} from "../acp/acp-events";

/** OpenCode 1.x speaks a different HTTP API. Mains talks to 2.x over ACP. */
export const MINIMUM_OPENCODE_VERSION = "2.0.0";

export interface ParsedOpenCodeVersion {
  version: string;
  major: number;
}

export interface OpenCodeAuthIntegration {
  id: string;
  name: string;
}

/** `opencode auth list --format json`. Names only; credential secrets stay out. */
export function parseOpenCodeAuthList(stdout: string): OpenCodeAuthIntegration[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as { id?: unknown; name?: unknown; connections?: unknown };
    const connections = Array.isArray(record.connections) ? record.connections : [];
    const stored = connections.some((connection) =>
      connection && typeof connection === "object" && (connection as { type?: unknown }).type === "credential",
    );
    if (!stored || typeof record.id !== "string" || typeof record.name !== "string") return [];
    return [{ id: record.id, name: record.name }];
  });
}

export function parseOpenCodeVersion(output: string): ParsedOpenCodeVersion | null {
  const match = output.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return { version: `${match[1]}.${match[2]}.${match[3]}`, major: Number(match[1]) };
}

export function openCodeCliCompatibility(
  output: string,
): "supported" | "unsupported" | "unknown" {
  const parsed = parseOpenCodeVersion(output);
  if (!parsed) return "unknown";
  return parsed.major >= 2 ? "supported" : "unsupported";
}

/** OpenCode's own stand-in before it has named the session. */
const OPENCODE_PLACEHOLDER_TITLE = /^(?:New|Child) session - \d{4}-\d{2}-\d{2}T/;

/** A generated session title. Placeholders and blanks stay off the run. */
export function openCodeSessionTitle(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const trimmed = title.trim();
  if (!trimmed || OPENCODE_PLACEHOLDER_TITLE.test(trimmed)) return null;
  return trimmed;
}

/** Title of one session inside a `session/list` result. */
export function titleFromSessionList(result: unknown, sessionId: string): string | null {
  const sessions = (result as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(sessions)) return null;
  const match = sessions.find((entry) =>
    !!entry && typeof entry === "object" && (entry as { sessionId?: unknown }).sessionId === sessionId,
  ) as { title?: unknown } | undefined;
  return openCodeSessionTitle(match?.title);
}
