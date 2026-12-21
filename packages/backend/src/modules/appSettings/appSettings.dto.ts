import type { appSettings } from "../../db/schema";

// ─────────────────────────────────────────────────────────────
// Database Record
// ─────────────────────────────────────────────────────────────
export type AppSettingsRecord = typeof appSettings.$inferSelect;

// ─────────────────────────────────────────────────────────────
// Patch — only mutable fields. id/accountId/createdAt/updatedAt
// are owned by the module and stripped from any incoming patch.
// ─────────────────────────────────────────────────────────────
export type AppSettingsPatch = Partial<{
  activeSpaceId: string | null;
  enableWorktrees: boolean;
  showToolCalls: boolean;
  preventSleepDuringRuns: boolean;
  notifyOnRunComplete: boolean;
  notifyOnToolApproval: boolean;
  showMenuBarIcon: boolean;
  appshotsEnabled: boolean;
  appshotsShortcut: string;
  keyboardShortcutOverrides: string;
  backendRemoteAccess: boolean;
  backendLanAccess: boolean;
  backendTailscaleHttps: boolean;
  keepAwakeForRemoteAccess: boolean;
  backendId: string | null;
  commitInstructions: string;
  prInstructions: string;
  playbookCondition: import("@mains/contracts/playbooks").PlaybookModel;
  atlasAutoTagging: string;
}>;
