import type { ProviderId } from "./provider-ids";
import type { AntigravityPermissionMode } from "./run-settings";

export const MOBILE_PROVIDER_SETTINGS_CAPABILITY = "mobileProviderSettings";
export const CLAUDE_OUTPUT_STYLES = ["default", "Proactive", "Concise", "Explanatory", "Learning"] as const;
export type ClaudeOutputStyle = typeof CLAUDE_OUTPUT_STYLES[number];

export interface MobileProviderSettings {
  id: ProviderId;
  enabled: boolean;
  antigravityPermissionModes?: AntigravityPermissionMode[];
  account?: { title: string; detail?: string | null; plan?: string | null } | null;
  cli: {
    installed?: boolean | null;
    version?: string | null;
    channel?: string | null;
    updatesWithMains?: boolean;
    compatibility?: "supported" | "newer" | "unsupported" | "unknown" | null;
    minimumVersion?: string | null;
    outdated?: boolean;
  };
  usage?: {
    windows: Array<{
      label: string;
      group?: string | null;
      usedPercent: number;
      resetsAt?: number | null;
      used?: number | null;
      total?: number | null;
    }>;
    /** Optional and separate so older clients still decode every ordinary window. */
    spending?: Array<{
      group?: string | null;
      label: string;
      amount?: string;
      usedPercent: number | null;
      resetsAt?: number;
      reached?: boolean;
    }>;
    resetCredits?: number | null;
    resetCreditsExpireAt?: number | null;
    ordinaryUsageAllowed?: boolean | null;
  };
  outputStyle?: string | null;
}
