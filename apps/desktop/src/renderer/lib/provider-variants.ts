// ─────────────────────────────────────────────────────────────
// Provider-variant descriptor
//
// One table answering "what does provider-variant X look like and support?"
// so components and hooks read fields instead of re-deriving the answer with
// scattered `variant === "..."` ternaries. See CONTEXT.md "Provider variants".
//
// Renderer-only: the main-process drivers read the same config keys but never
// branch on variant (each driver only handles its own provider), so the table
// lives where the branching pain is. The config-key fields below are the
// renderer's half of a contract shared with the drivers — keep them in sync
// with what each driver reads (claude: permissionMode; codex:
// sandboxMode, modelReasoningEffort, serviceTier; cursor: mode).
// ─────────────────────────────────────────────────────────────

import type { IconComponent } from "@/lib/icon-registry";
import { Antigravity, AntigravityColor, CopilotStatic, Codex, Cursor, OpenCode, Pi } from "@/components/ui/icons";
import { Claude } from "@/components/ui/icons/space";
import { DEFAULT_CLAUDE_PERMISSION_MODE } from "../../shared/claude-permission-modes";
import { LEGACY_COPILOT_PROVIDER_ID, PROVIDER_IDS, type StoredProviderId } from "../../shared/provider-ids";
import { PLAN_EXIT_SETTINGS, type PlanExitConfig } from "@mains/contracts/plan-decision";
import { DEFAULT_ANTIGRAVITY_PERMISSION_MODE, DEFAULT_PI_PERMISSION_MODE } from "@mains/contracts/run-settings";

export type ProviderVariant = "claude" | "history" | "codex" | "cursor" | "opencode" | "antigravity" | "pi";

/** Variant of the surface the user is on: a provider variant on `/code`, "default" elsewhere. */
export type WorkspaceVariant = ProviderVariant | "default";

/**
 * How a variant stores its "fast mode" toggle. Codex maps it to the "fast"
 * service tier (and accepts the legacy "priority" id); the others use a plain
 * boolean.
 */
export type FastModeStyle =
  | { kind: "boolean"; key: "fastMode" }
  | { kind: "serviceTier"; key: "serviceTier"; on: string; match: string[] };

export interface ProviderVariantDescriptor {
  variant: ProviderVariant;
  providerId: StoredProviderId;
  /** Human-facing name ("Claude", "Codex", …) — the one source for tab/page/picker labels. */
  label: string;
  /** Tab/header icon for this variant. */
  icon: IconComponent;
  /** Brand artwork for surfaces that use provider colors. */
  accentIcon?: IconComponent;
  /** Tint for a monochrome icon on those surfaces, such as Claude's orange. */
  accentClassName?: string;
  /** Brand color token for surfaces that need to resolve a color outside CSS. */
  brandColorToken: `--color-${string}`;
  /** Sets the provider's brand tint for user messages. */
  userBubbleTintClassName: string;

  // ── config-key contract (renderer reads/writes; mirrors the drivers' reads) ──
  /** Config key holding the permission/sandbox mode. */
  permissionKey: string;
  /** Default permission mode when the config key is unset. */
  permissionDefault: string;
  /** Config key holding the effort level. */
  effortKey: "modelReasoningEffort" | "effortLevel";
  /**
   * Preferred effort level when the selected model supports effort but the
   * config holds none. `pickDefaultEffort` clamps this to what the model
   * actually offers, so a variant never has to enumerate per-model levels.
   */
  effortDefault: string;
  /**
   * When true, "thinking on" is inferred from the presence of an effort value
   * (no separate `thinkingMode` boolean), and an effort change writes only
   * `effortKey`. When false, thinking is its own `thinkingMode` boolean.
   */
  thinkingCoupledToEffort: boolean;
  fastMode: FastModeStyle;

  /**
   * Shell command that (re)authenticates this variant's CLI, offered when a
   * run fails with an auth error or the account probe reports signed-out.
   * Runs in the in-app terminal — the login flows are interactive.
   */
  authLoginCommand: string;
  /**
   * Terminal command that installs this variant's CLI, or null when Mains
   * bundles the runtime and nothing needs installing (a missing bundled
   * runtime means a damaged Mains installation).
   */
  installCommand: string | null;
  /** Setup guide offered beside the install and sign-in steps. */
  setupGuideUrl: string;

  // ── capability flags (drive UI gates and behavior) ──
  supportsUltracode: boolean;
  supportsPlanMode: boolean;
  supportsGoalMode: boolean;
  supportsSkills: boolean;
  /** Whether a run can grant access to folders outside its working directory. */
  supportsAdditionalDirectories: boolean;
  /** Whether the provider's driver implements the plugin API (gates the Plugins page). */
  supportsPlugins: boolean;
  /** Whether the provider can use the Atlas library and Page tools. */
  supportsAtlas: boolean;
  /** Global plugin UIs opened without an agent turn. */
  supportsMcpAppExtensions: boolean;
  supportsTurnSteer: boolean;
  supportsRealtime: boolean;

  // ── /code page wiring (was per-route props before the agent routes unified) ──
  planExit?: PlanExitConfig;
  enableForkRun: boolean;
  /**
   * Whether the provider offers follow-ups at the end of a turn. Claude and
   * Cursor emit them as their own event; Codex writes them into the message as
   * `:codex-followup[…]{prompt="…"}` directives, which the event mapper lifts
   * onto the same channel.
   */
  enableSuggestions: boolean;
  /** Allows editing and sending transcript suggestions through the desktop composer. */
  supportsStoredSuggestionActions?: boolean;
  /** Can sample a follow-up from a completed provider turn. */
  supportsFollowUpSuggestions?: boolean;
}

export const PROVIDER_VARIANTS: Record<Exclude<ProviderVariant, "history">, ProviderVariantDescriptor> = {
  claude: {
    variant: "claude",
    label: "Claude",
    providerId: PROVIDER_IDS.claude,
    icon: Claude,
    accentClassName: "text-claude",
    brandColorToken: "--color-claude",
    userBubbleTintClassName: "[--user-bubble-tint:var(--color-claude)]",
    permissionKey: "permissionMode",
    permissionDefault: DEFAULT_CLAUDE_PERMISSION_MODE,
    effortKey: "effortLevel",
    effortDefault: "medium",
    thinkingCoupledToEffort: false,
    fastMode: { kind: "boolean", key: "fastMode" },
    authLoginCommand: "claude auth login",
    installCommand: null,
    setupGuideUrl: "https://docs.anthropic.com/en/docs/claude-code",
    supportsUltracode: true,
    supportsPlanMode: false,
    supportsGoalMode: false,
    supportsSkills: true,
    supportsAdditionalDirectories: true,
    supportsPlugins: true,
    supportsAtlas: true,
    supportsMcpAppExtensions: false,
    supportsTurnSteer: true,
    supportsRealtime: false,
    planExit: PLAN_EXIT_SETTINGS[PROVIDER_IDS.claude],
    enableForkRun: true,
    enableSuggestions: true,
    supportsStoredSuggestionActions: true,
  },
  codex: {
    variant: "codex",
    label: "Codex",
    providerId: PROVIDER_IDS.codex,
    icon: Codex,
    accentClassName: "text-codex",
    brandColorToken: "--color-codex",
    userBubbleTintClassName: "[--user-bubble-tint:var(--color-codex)]",
    permissionKey: "sandboxMode",
    permissionDefault: "workspace-write",
    effortKey: "modelReasoningEffort",
    effortDefault: "medium",
    thinkingCoupledToEffort: true,
    fastMode: { kind: "serviceTier", key: "serviceTier", on: "fast", match: ["fast", "priority"] },
    authLoginCommand: "codex login",
    installCommand: "npm install -g @openai/codex",
    setupGuideUrl: "https://developers.openai.com/codex/cli",
    supportsUltracode: false,
    supportsPlanMode: true,
    supportsGoalMode: true,
    supportsSkills: true,
    supportsAdditionalDirectories: true,
    supportsPlugins: true,
    supportsAtlas: true,
    supportsMcpAppExtensions: true,
    supportsTurnSteer: true,
    supportsRealtime: true,
    planExit: PLAN_EXIT_SETTINGS[PROVIDER_IDS.codex],
    enableForkRun: true,
    enableSuggestions: true,
    supportsFollowUpSuggestions: true,
  },
  cursor: {
    variant: "cursor",
    label: "Cursor",
    providerId: PROVIDER_IDS.cursor,
    icon: Cursor,
    brandColorToken: "--color-cursor",
    userBubbleTintClassName: "[--user-bubble-tint:var(--color-cursor)]",
    permissionKey: "mode",
    permissionDefault: "agent",
    effortKey: "effortLevel",
    effortDefault: "medium",
    thinkingCoupledToEffort: false,
    fastMode: { kind: "boolean", key: "fastMode" },
    authLoginCommand: "agent login",
    installCommand: "curl https://cursor.com/install -fsS | bash",
    setupGuideUrl: "https://docs.cursor.com/en/cli/overview",
    supportsUltracode: false,
    supportsPlanMode: false,
    supportsGoalMode: false,
    supportsSkills: false,
    supportsAdditionalDirectories: false,
    supportsPlugins: false,
    supportsAtlas: false,
    supportsMcpAppExtensions: false,
    supportsTurnSteer: false,
    supportsRealtime: false,
    planExit: PLAN_EXIT_SETTINGS[PROVIDER_IDS.cursor],
    enableForkRun: true,
    enableSuggestions: true,
  },
  opencode: {
    variant: "opencode",
    label: "OpenCode",
    providerId: PROVIDER_IDS.opencode,
    icon: OpenCode,
    accentClassName: "text-opencode dark:text-[color-mix(in_srgb,var(--color-opencode)_75%,var(--color-primary))]",
    brandColorToken: "--color-opencode",
    userBubbleTintClassName: "[--user-bubble-tint:var(--color-opencode)]",
    permissionKey: "agent",
    permissionDefault: "build",
    effortKey: "effortLevel",
    effortDefault: "medium",
    thinkingCoupledToEffort: false,
    fastMode: { kind: "boolean", key: "fastMode" },
    authLoginCommand: "opencode auth login",
    installCommand: "npm install -g @opencode/cli",
    setupGuideUrl: "https://opencode.ai/docs",
    supportsUltracode: false,
    supportsPlanMode: false,
    supportsGoalMode: false,
    supportsSkills: false,
    supportsAdditionalDirectories: false,
    supportsPlugins: false,
    supportsAtlas: false,
    supportsMcpAppExtensions: false,
    supportsTurnSteer: false,
    supportsRealtime: false,
    planExit: PLAN_EXIT_SETTINGS[PROVIDER_IDS.opencode],
    enableForkRun: true,
    enableSuggestions: false,
  },
  antigravity: {
    variant: "antigravity",
    label: "Antigravity",
    providerId: PROVIDER_IDS.antigravity,
    icon: Antigravity,
    accentIcon: AntigravityColor,
    brandColorToken: "--color-gemini",
    userBubbleTintClassName: "[--user-bubble-tint:var(--color-gemini)]",
    permissionKey: "mode",
    permissionDefault: DEFAULT_ANTIGRAVITY_PERMISSION_MODE,
    effortKey: "effortLevel",
    effortDefault: "medium",
    thinkingCoupledToEffort: true,
    fastMode: { kind: "boolean", key: "fastMode" },
    authLoginCommand: "agy acp --login",
    installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    setupGuideUrl: "https://antigravity.google/docs/getting-started?tab=cli",
    supportsUltracode: false,
    supportsPlanMode: false,
    supportsGoalMode: false,
    supportsSkills: false,
    supportsAdditionalDirectories: false,
    supportsPlugins: false,
    supportsAtlas: false,
    supportsMcpAppExtensions: false,
    supportsTurnSteer: true,
    supportsRealtime: false,
    planExit: PLAN_EXIT_SETTINGS[PROVIDER_IDS.antigravity],
    enableForkRun: false,
    enableSuggestions: false,
  },
  pi: {
    variant: "pi",
    label: "Pi",
    providerId: PROVIDER_IDS.pi,
    icon: Pi,
    accentClassName: "text-pi",
    brandColorToken: "--color-pi",
    userBubbleTintClassName: "[--user-bubble-tint:var(--color-pi)]",
    permissionKey: "permissionMode",
    permissionDefault: DEFAULT_PI_PERMISSION_MODE,
    effortKey: "effortLevel",
    effortDefault: "medium",
    thinkingCoupledToEffort: true,
    fastMode: { kind: "boolean", key: "fastMode" },
    authLoginCommand: "pi",
    installCommand: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
    setupGuideUrl: "https://docs.earendil.com/pi/latest/quickstart",
    supportsUltracode: false,
    supportsPlanMode: false,
    supportsGoalMode: false,
    supportsSkills: false,
    supportsAdditionalDirectories: false,
    supportsPlugins: false,
    supportsAtlas: false,
    supportsMcpAppExtensions: false,
    supportsTurnSteer: false,
    supportsRealtime: false,
    enableForkRun: false,
    enableSuggestions: false,
  },
};

// Only used to render saved chats. Keep it outside the selectable provider table.
const HISTORY_VARIANT: ProviderVariantDescriptor = {
  ...PROVIDER_VARIANTS.opencode,
  variant: "history",
  label: "Copilot",
  providerId: LEGACY_COPILOT_PROVIDER_ID,
  icon: CopilotStatic,
  brandColorToken: "--color-copilot",
  userBubbleTintClassName: "[--user-bubble-tint:var(--color-copilot)]",
  authLoginCommand: "",
  installCommand: null,
  setupGuideUrl: "",
  enableForkRun: false,
};

export function getProviderVariant(variant: ProviderVariant): ProviderVariantDescriptor {
  return variant === "history" ? HISTORY_VARIANT : PROVIDER_VARIANTS[variant];
}

/**
 * Canonical low→high ordering of effort levels, used to clamp a preferred level
 * onto whatever the selected model actually advertises.
 */
const EFFORT_RANK = ["minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * Resolve the effort level to select when a model supports effort but none is
 * stored. Prefers `preferred`; otherwise the supported level closest to it in
 * `EFFORT_RANK`, so a model missing "medium" lands on "low"/"high" rather than
 * jumping to the most expensive tier. Returns "" when the model has no levels.
 */
export function pickDefaultEffort(
  supported: readonly string[] | undefined,
  preferred: string,
): string {
  if (!supported || supported.length === 0) return "";
  if (supported.includes(preferred)) return preferred;

  const target = EFFORT_RANK.indexOf(preferred);
  if (target < 0) return supported[supported.length - 1];

  let best: string | undefined;
  let bestDistance = Infinity;
  for (const level of supported) {
    const rank = EFFORT_RANK.indexOf(level);
    if (rank < 0) continue;
    // Ties (equidistant above/below) resolve downward: `<` keeps the first
    // match, and the loop walks `supported` in the driver's low→high order.
    const distance = Math.abs(rank - target);
    if (distance < bestDistance) {
      best = level;
      bestDistance = distance;
    }
  }
  return best ?? supported[supported.length - 1];
}

/**
 * Reverse lookup for callers that hold a provider id (pulse pickers, stats
 * filters) rather than a variant. Undefined for non-agent provider ids.
 */
export function getProviderVariantById(
  providerId: string,
): ProviderVariantDescriptor | undefined {
  if (providerId === LEGACY_COPILOT_PROVIDER_ID) return HISTORY_VARIANT;
  return Object.values(PROVIDER_VARIANTS).find(
    (d) => d.providerId === providerId,
  );
}
