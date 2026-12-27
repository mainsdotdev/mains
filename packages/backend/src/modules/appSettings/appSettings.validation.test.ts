import { describe, it, expect } from "vitest";
import { sanitizeAppSettingsPatch, validateOnboardingSelection } from "./appSettings.validation";

describe("sanitizeAppSettingsPatch", () => {
  it("returns null for non-objects", () => {
    expect(sanitizeAppSettingsPatch(null)).toBeNull();
    expect(sanitizeAppSettingsPatch(undefined)).toBeNull();
    expect(sanitizeAppSettingsPatch("string")).toBeNull();
    expect(sanitizeAppSettingsPatch(42)).toBeNull();
    expect(sanitizeAppSettingsPatch(true)).toBeNull();
  });

  it("keeps all mutable fields", () => {
    const patch = {
      activeSpaceId: "s1",
      showToolCalls: false,
      preventSleepDuringRuns: true,
      notifyOnRunComplete: false,
      notifyOnToolApproval: true,
      showMenuBarIcon: false,
      commitInstructions: "use conventional commits",
      prInstructions: "include a test plan",
    };
    expect(sanitizeAppSettingsPatch(patch)).toEqual(patch);
  });

  it("offers Agent Conditions only on providers that generate text in isolation", () => {
    for (const providerId of ["claude_code", "codex"]) {
      const playbookCondition = { providerId, model: "small" };
      expect(sanitizeAppSettingsPatch({ playbookCondition })).toEqual({ playbookCondition });
    }
    expect(sanitizeAppSettingsPatch({ playbookCondition: { providerId: "", model: "" } })).toEqual({ playbookCondition: { providerId: "", model: "" } });
    for (const providerId of ["cursor", "opencode", "pi", "antigravity"]) {
      expect(() => sanitizeAppSettingsPatch({ playbookCondition: { providerId, model: "small" } })).toThrow("Choose Claude or Codex");
    }
  });

  it("strips unknown keys", () => {
    const result = sanitizeAppSettingsPatch({
      showToolCalls: false,
      somethingMadeUp: "hi",
      enableWorktrees: true,
    });
    expect(result).toEqual({ showToolCalls: false });
  });

  it("strips immutable fields (id, accountId, createdAt, updatedAt)", () => {
    const result = sanitizeAppSettingsPatch({
      id: "hacked",
      accountId: "hacked",
      createdAt: 0,
      updatedAt: 0,
      showToolCalls: false,
    });
    expect(result).toEqual({ showToolCalls: false });
  });

  it("keeps Appshots runtime settings behind its dedicated IPC", () => {
    expect(
      sanitizeAppSettingsPatch({
        appshotsEnabled: false,
        appshotsShortcut: "Command+Shift+A",
      }),
    ).toEqual({});
  });

  it("preserves null for activeSpaceId", () => {
    expect(sanitizeAppSettingsPatch({ activeSpaceId: null })).toEqual({
      activeSpaceId: null,
    });
  });

  it("returns an empty patch for an empty object", () => {
    expect(sanitizeAppSettingsPatch({})).toEqual({});
  });
});

describe("validateOnboardingSelection", () => {
  it("accepts provider and notification choices and ignores the legacy worktree preference", () => {
    const choices = { providerSpaces: { codex: "codex" }, notifyOnRunComplete: false };
    expect(validateOnboardingSelection(choices)).toEqual(choices);
    expect(validateOnboardingSelection({ ...choices, enableWorktrees: true })).toEqual(choices);
  });
});
