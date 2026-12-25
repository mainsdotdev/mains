/**
 * Canonical provider identifiers used across the IPC boundary, the
 * `providers` DB table primary keys, and the `runs.provider_id` foreign key.
 *
 * Both renderer and main code should import from here instead of repeating
 * the literal — keeps "what does provider X go by?" answered in one place,
 * and lets the type system catch typos like `claude` vs `claude_code`.
 */

/** Persisted in earlier runs, spaces and usage records. Never an execution target. */
export const LEGACY_COPILOT_PROVIDER_ID = "copilot_cli";

export const PROVIDER_IDS = {
  claude: "claude_code",
  codex: "codex",
  cursor: "cursor",
  opencode: "opencode",
  antigravity: "antigravity",
  pi: "pi",
} as const;

export type ProviderId = (typeof PROVIDER_IDS)[keyof typeof PROVIDER_IDS];

/**
 * Ordered tuple of supported provider IDs.
 * Order matters for some legacy callers (adapter factory iteration, settings
 * default selection); preserve claude → codex → cursor → opencode, then appended providers.
 */
export const SUPPORTED_PROVIDER_IDS = [
  PROVIDER_IDS.claude,
  PROVIDER_IDS.codex,
  PROVIDER_IDS.cursor,
  PROVIDER_IDS.opencode,
  PROVIDER_IDS.antigravity,
  PROVIDER_IDS.pi,
] as const satisfies readonly ProviderId[];

export type StoredProviderId = ProviderId | typeof LEGACY_COPILOT_PROVIDER_ID;

const PROVIDER_ID_SET: ReadonlySet<string> = new Set(SUPPORTED_PROVIDER_IDS);

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && PROVIDER_ID_SET.has(value);
}

export function isStoredProviderId(value: unknown): value is StoredProviderId {
  return value === LEGACY_COPILOT_PROVIDER_ID || isProviderId(value);
}
