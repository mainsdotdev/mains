import { ACCOUNT_ID, SETTINGS_ID } from "./appSettings.constants";
import { appSettingsRepo } from "./appSettings.repo";
import { sanitizeAppSettingsPatch, validateOnboardingSelection } from "./appSettings.validation";
import type { AppSettingsRecord } from "./appSettings.dto";
import type { AtlasAutoTagging } from "@mains/contracts/atlas";
import { SEEDED_SPACE_IDS } from "@mains/contracts/spaces";

// ─────────────────────────────────────────────────────────────
// Service - Business Logic
//
// Throw-style: methods return plain values and throw on failure; the
// ServiceResponse envelope is applied by handle() at the IPC seam.
// See CONTEXT.md "handle".
// ─────────────────────────────────────────────────────────────
export const appSettingsService = {
  async ensureSettings(): Promise<AppSettingsRecord> {
    const existing = await appSettingsRepo.findById(SETTINGS_ID);
    if (existing) return existing;

    await appSettingsRepo.createDefaultAccount();
    await appSettingsRepo.create({ id: SETTINGS_ID, accountId: ACCOUNT_ID });

    const created = await appSettingsRepo.findById(SETTINGS_ID);
    if (!created) {
      throw new Error("Failed to create app settings");
    }
    return created;
  },

  async getSettings(): Promise<AppSettingsRecord> {
    return this.ensureSettings();
  },

  async completeOnboarding(input: unknown) {
    const selection = validateOnboardingSelection(input);
    const { providersService } = await import("../providers");
    const installed = await providersService.detectInstalled();
    if (SEEDED_SPACE_IDS.some((id) => selection.providerSpaces[id] && installed[id] !== true)) {
      throw new Error("A selected agent’s CLI is no longer available. Recheck your providers.");
    }
    await this.ensureSettings();
    return appSettingsRepo.completeOnboarding(SETTINGS_ID, selection);
  },

  /**
   * Internal write for the backend-access toggles. These fields are
   * deliberately absent from the renderer patch allowlist
   * (sanitizeAppSettingsPatch) — only main-process code flips them.
   */
  async updateBackendAccess(patch: {
    backendRemoteAccess?: boolean;
    backendLanAccess?: boolean;
    backendTailscaleHttps?: boolean;
    keepAwakeForRemoteAccess?: boolean;
  }): Promise<void> {
    await this.ensureSettings();
    await appSettingsRepo.update(SETTINGS_ID, patch);
  },

  /**
   * Internal write for the backend identity — minted once by the backend
   * module, never settable from the renderer (absent from the patch allowlist).
   */
  async setBackendId(backendId: string): Promise<void> {
    await this.ensureSettings();
    await appSettingsRepo.update(SETTINGS_ID, { backendId });
  },

  /**
   * Internal write for the Appshots runtime. Keeping these fields out of the
   * renderer settings allowlist prevents the database and the registered
   * global shortcut from drifting apart.
   */
  async updateAppshotsSettings(patch: {
    appshotsEnabled?: boolean;
    appshotsShortcut?: string;
  }): Promise<AppSettingsRecord> {
    await this.ensureSettings();
    const updated = await appSettingsRepo.update(SETTINGS_ID, patch);
    if (!updated) throw new Error("Failed to update Lens settings");
    return updated;
  },

  /**
   * Internal write for the desktop shortcut registry. Renderer settings use
   * the local-only keyboardShortcuts IPC surface so a remote client cannot
   * rewrite shortcuts on the host Mac.
   */
  async updateKeyboardShortcutOverrides(
    keyboardShortcutOverrides: string,
  ): Promise<AppSettingsRecord> {
    await this.ensureSettings();
    const updated = await appSettingsRepo.update(SETTINGS_ID, {
      keyboardShortcutOverrides,
    });
    if (!updated) throw new Error("Failed to update keyboard shortcuts");
    return updated;
  },

  /** Atlas owns consent revisions, model validation and ordered policy writes. */
  async updateAtlasAutoTagging(config: AtlasAutoTagging): Promise<AppSettingsRecord> {
    await this.ensureSettings();
    const updated = await appSettingsRepo.update(SETTINGS_ID, { atlasAutoTagging: JSON.stringify(config) });
    if (!updated) throw new Error("Failed to update automatic tagging settings");
    return updated;
  },

  async updateSettings(patch: unknown): Promise<AppSettingsRecord> {
    const sanitized = sanitizeAppSettingsPatch(patch);
    if (!sanitized) {
      throw new Error("patch must be an object");
    }

    await this.ensureSettings();
    const updated = await appSettingsRepo.update(SETTINGS_ID, sanitized);
    if (!updated) {
      throw new Error("Failed to update settings");
    }
    return updated;
  },
};
