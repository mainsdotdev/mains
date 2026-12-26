import { isSeededSpaceId, type OnboardingSpaceSelection } from "@mains/contracts/spaces";
import { isIsolatedTextProviderId } from "@mains/contracts/provider-ids";
import type { AppSettingsPatch } from "./appSettings.dto";

// ─────────────────────────────────────────────────────────────
// Mutable fields allowlist. Anything not in this set is silently
// stripped from incoming patches — guards against callers trying
// to write id/accountId/createdAt/updatedAt.
// ─────────────────────────────────────────────────────────────
const MUTABLE_FIELDS = new Set<keyof AppSettingsPatch>([
  "activeSpaceId",
  "enableWorktrees",
  "showToolCalls",
  "preventSleepDuringRuns",
  "notifyOnRunComplete",
  "notifyOnToolApproval",
  "showMenuBarIcon",
  "commitInstructions",
  "prInstructions",
]);

export function sanitizeAppSettingsPatch(
  patch: unknown,
): AppSettingsPatch | null {
  if (!patch || typeof patch !== "object") return null;
  const out: AppSettingsPatch = {};
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (key === "playbookCondition") {
      const { providerId, model } = (value ?? {}) as Partial<NonNullable<AppSettingsPatch["playbookCondition"]>>;
      if (typeof providerId !== "string" || typeof model !== "string" || !!providerId !== !!model ||
          [providerId, model].some(s => s.length > 200 || s !== s.trim() || /\p{Cc}/u.test(s))) {
        throw new Error("Choose a provider and model for Condition");
      }
      if (providerId && !isIsolatedTextProviderId(providerId)) throw new Error("Choose Claude or Codex for Condition");
      out.playbookCondition = { providerId, model };
    }
    if (MUTABLE_FIELDS.has(key as keyof AppSettingsPatch)) {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}

export function validateOnboardingSelection(input: unknown): OnboardingSpaceSelection {
  if (!input || typeof input !== "object") throw new Error("Missing onboarding choices");
  const { providerSpaces, enableWorktrees, notifyOnRunComplete } =
    input as Partial<OnboardingSpaceSelection>;
  if (
    !providerSpaces ||
    typeof providerSpaces !== "object" ||
    Array.isArray(providerSpaces) ||
    typeof enableWorktrees !== "boolean" ||
    typeof notifyOnRunComplete !== "boolean"
  ) {
    throw new Error("Invalid onboarding choices");
  }
  const entries = Object.entries(providerSpaces);
  if (!entries.length || entries.some(([provider, spaceId]) =>
    !isSeededSpaceId(provider) || typeof spaceId !== "string" || !spaceId
  )) {
    throw new Error("Choose at least one available provider");
  }
  return { providerSpaces: Object.fromEntries(entries), enableWorktrees, notifyOnRunComplete };
}
