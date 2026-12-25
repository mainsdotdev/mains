import { CLAUDE_PERMISSION_MODE_IDS, DEFAULT_CLAUDE_PERMISSION_MODE } from "./claude-permission-modes";
import { PROVIDER_IDS, type ProviderId } from "./provider-ids";

export const ANTIGRAVITY_PERMISSION_MODE_IDS = ["default", "accept-edits", "auto", "plan"] as const;
export type AntigravityPermissionMode = (typeof ANTIGRAVITY_PERMISSION_MODE_IDS)[number];
export const DEFAULT_ANTIGRAVITY_PERMISSION_MODE = "auto" satisfies AntigravityPermissionMode;

export const PI_PERMISSION_MODE_IDS = ["default", "full-access"] as const;
export type PiPermissionMode = (typeof PI_PERMISSION_MODE_IDS)[number];
export const DEFAULT_PI_PERMISSION_MODE = "full-access" satisfies PiPermissionMode;

/**
 * The permission / sandbox mode each provider accepts, and the config key it
 * lives under. Ids only — labels are a renderer concern
 * (`lib/provider-modes.ts`).
 */
export const PERMISSION_MODE_IDS: Record<ProviderId, readonly string[]> = {
  [PROVIDER_IDS.claude]: CLAUDE_PERMISSION_MODE_IDS,
  [PROVIDER_IDS.codex]: ["read-only", "workspace-write", "danger-full-access"],
  [PROVIDER_IDS.cursor]: ["ask", "agent", "plan"],
  [PROVIDER_IDS.opencode]: ["build", "plan"],
  [PROVIDER_IDS.antigravity]: ANTIGRAVITY_PERMISSION_MODE_IDS,
  [PROVIDER_IDS.pi]: PI_PERMISSION_MODE_IDS,
};

export const PERMISSION_CONFIG_KEY: Record<ProviderId, string> = {
  [PROVIDER_IDS.claude]: "permissionMode",
  [PROVIDER_IDS.codex]: "sandboxMode",
  [PROVIDER_IDS.cursor]: "mode",
  [PROVIDER_IDS.opencode]: "agent",
  [PROVIDER_IDS.antigravity]: "mode",
  [PROVIDER_IDS.pi]: "permissionMode",
};

export function permissionModeIdsFor(providerId: string): readonly string[] {
  return PERMISSION_MODE_IDS[providerId as ProviderId] ?? [];
}

export function permissionConfigKeyFor(providerId: string): string | null {
  return PERMISSION_CONFIG_KEY[providerId as ProviderId] ?? null;
}

/**
 * The provider-config keys the composer's run settings live under — and the
 * config keys included in conversation snapshots. Paired devices also receive
 * the Codex voice preference separately through `providerForPairedDevice`;
 * credentials such as apiKey and baseUrl never leave the Mac.
 */
export const RUN_SETTING_CONFIG_KEYS = [
  "effortLevel",
  "thinkingMode",
  "ultracode",
  "modelReasoningEffort",
  "permissionMode",
  "sandboxMode",
  "permissionProfile",
  "mode",
  "fastMode",
  "serviceTier",
  "goalMode",
  "planMode",
  "agent",
] as const;

export interface RunSettingConfig {
  effortLevel?: string;
  modelReasoningEffort?: string;
  permissionMode?: string;
  sandboxMode?: string;
  /** Named Codex profile; empty explicitly selects the legacy sandbox. */
  permissionProfile?: string;
  mode?: string;
  serviceTier?: string;
  thinkingMode?: boolean;
  ultracode?: boolean;
  fastMode?: boolean;
  goalMode?: boolean;
  planMode?: boolean;
  /** OpenCode primary agent (`build` or `plan`). */
  agent?: string;
}

/** A speed option advertised by the provider's model catalog. */
export interface ModelServiceTier {
  id: string;
  name: string;
  description?: string;
}

/** Preferences for the next message, stored in runs.configSnapshot.conversationSettings. */
export interface ConversationSettings {
  model: string;
  config: RunSettingConfig;
}

/** Automatic catalog corrections must not become a user's new-chat defaults. */
export type SettingsChangeSource = "user" | "automatic";

export function pickRunSettingConfig(config: Record<string, unknown> = {}): RunSettingConfig {
  return Object.fromEntries(RUN_SETTING_CONFIG_KEYS.flatMap((key) => {
    const value = config[key];
    return typeof value === "string" || typeof value === "boolean" ? [[key, value]] : [];
  }));
}

/** Explicit empty/false values keep another chat's provider defaults from leaking in. */
export function snapshotRunSettingConfig(providerId: string, config: Record<string, unknown> = {}): RunSettingConfig {
  const defaults: Record<string, string> = {
    [PROVIDER_IDS.claude]: DEFAULT_CLAUDE_PERMISSION_MODE,
    [PROVIDER_IDS.codex]: "workspace-write",
    [PROVIDER_IDS.cursor]: "agent",
    [PROVIDER_IDS.opencode]: "build",
    [PROVIDER_IDS.antigravity]: DEFAULT_ANTIGRAVITY_PERMISSION_MODE,
    [PROVIDER_IDS.pi]: DEFAULT_PI_PERMISSION_MODE,
  };
  const permissionKey = permissionConfigKeyFor(providerId);
  const coupledThinking = providerId === PROVIDER_IDS.codex;
  const thinkingMode = typeof config.thinking === "boolean" ? config.thinking :
    coupledThinking && !!config.modelReasoningEffort;
  return {
    effortLevel: "", modelReasoningEffort: "", thinkingMode,
    ultracode: false, fastMode: false, serviceTier: "", goalMode: false, planMode: false,
    ...(permissionKey ? { [permissionKey]: defaults[providerId] } : {}),
    ...(providerId === PROVIDER_IDS.codex ? { permissionProfile: "" } : {}),
    ...pickRunSettingConfig(config),
  };
}

export function conversationSettingsFrom(snapshot: Record<string, unknown> | null | undefined): ConversationSettings | null {
  const value = snapshot?.conversationSettings;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const settings = value as ConversationSettings;
  if (typeof settings.model !== "string" || !settings.config || typeof settings.config !== "object" || Array.isArray(settings.config)) return null;
  return { model: settings.model, config: pickRunSettingConfig(settings.config as Record<string, unknown>) };
}
