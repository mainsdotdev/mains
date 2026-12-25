import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { createTestDb } from "../../../test/setup-db";
import { createAccount, createProvider, createRun, createWorkspace } from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import type Database from "better-sqlite3";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDiscoveredSkillDocument, rememberSkillDocuments } from "./skill-document-paths";

let db: DatabaseInstance;
let _sqlite: Database.Database;
let cleanup: () => void;

vi.mock("../../db/client", () => ({
  getDb: () => db,
}));

// Mock adapter functions
vi.mock("./adapters", () => ({
  listModelsForProvider: vi.fn().mockResolvedValue([
    { id: "gpt-4", name: "GPT-4" },
  ]),
  listCommandsForProvider: vi.fn().mockResolvedValue([
    { id: "run", name: "Run" },
  ]),
  listSkillsForProvider: vi.fn().mockResolvedValue([
    { id: "code", name: "Code" },
  ]),
  listInstalledPluginsForProvider: vi.fn().mockResolvedValue({
    marketplaces: [
      {
        name: "installed",
        path: "",
        interface: null,
        plugins: [{ id: "figma@installed", name: "figma", installed: true }],
      },
    ],
    marketplaceLoadErrors: [],
    remoteSyncError: null,
    featuredPluginIds: [],
  }),
  refreshWorkAdapterConfig: vi.fn(),
  getAccountInfoForProvider: vi.fn(),
  getRateLimitsForProvider: vi.fn(),
  listRealtimeVoicesForProvider: vi.fn(),
  selectRealtimeVoiceForProvider: vi.fn(),
  setGoalForProvider: vi.fn(),
}));

import { providersService, providerForPairedDevice } from "./providers.service";
import { listRealtimeVoicesForProvider, selectRealtimeVoiceForProvider } from "./adapters";

describe("providersService", () => {
  beforeEach(() => {
    ({ db, sqlite: _sqlite, cleanup } = createTestDb());
    createAccount(db, { id: "default" });
  });

  describe("changeMobileGoal", () => {
    it("admits only the mobile actions and checks the objective revision without fencing usage updates", async () => {
      createProvider(db, { id: "codex", isEnabled: true });
      const run = createRun(db, { providerId: "codex", mode: "developer", sessionId: "thread-1" });
      const current = { threadId: "thread-1", objective: "Keep the tests green", status: "active", tokensUsed: 1 };
      vi.spyOn(providersService, "getGoal").mockResolvedValue(current);
      const revision = (await providersService.getMobileGoalSummary(run.id))!.revision;
      const { setGoalForProvider } = await import("./adapters");
      vi.mocked(setGoalForProvider).mockImplementationOnce(async (_provider, id, params, guard) => {
        expect(id).toBe(run.id);
        expect(params).toEqual({ status: "paused", origin: "user" });
        expect(await guard?.ownsRun()).toBe(true);
        expect(guard?.matches({ ...current, tokensUsed: 100 })).toBe(true);
        expect(guard?.matches({ ...current, objective: "Different objective" })).toBe(false);
        return { ...current, status: "paused" };
      });
      await expect(providersService.changeMobileGoal(run.id, { action: "pause", expectedRevision: revision, origin: "automatic" })).rejects.toThrow("Invalid goal change");
      await expect(providersService.changeMobileGoal(run.id, { action: "pause", expectedRevision: revision })).resolves.toEqual({ applied: true });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  describe("getMobileGoalSummary", () => {
    it("projects only a bounded objective, status and usage from a local Codex thread", async () => {
      const workspace = createWorkspace(db, { rootPath: "/private/example/mains" });
      const run = createRun(db, { providerId: "codex", mode: "developer", workspaceId: workspace.id, sessionId: "thread-1" });
      vi.spyOn(providersService, "getGoal").mockResolvedValue({
        threadId: "thread-1", objective: "Update @/private/example/mains/src/Hero.tsx " + "🚀".repeat(3000),
        status: "active", tokensUsed: 26438, timeUsedSeconds: 14, tokenBudget: 99999, createdAt: 1,
      });
      const result = await providersService.getMobileGoalSummary(run.id);
      expect(result).toEqual({
        objective: expect.stringMatching(/^Update @src\/Hero\.tsx /), status: "active", tokensUsed: 26438, timeUsedSeconds: 14,
        objectiveTruncated: true, revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(Array.from(result!.objective)).toHaveLength(2048);
    });

    it("never reads a goal for a foreign, replica, archived or non-Codex run", async () => {
      const read = vi.spyOn(providersService, "getGoal");
      for (const run of [
        createRun(db, { providerId: "codex", accountId: "another-account" }),
        createRun(db, { providerId: "codex", ownerBackendId: "another-computer" }),
        createRun(db, { providerId: "codex", isArchived: true }),
        createRun(db, { providerId: "claude_code" }),
      ]) expect(await providersService.getMobileGoalSummary(run.id)).toBeNull();
      expect(read).not.toHaveBeenCalled();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // CRUD
  // ─────────────────────────────────────────────────────────────
  describe("getAll", () => {
    it("returns empty array when no providers", async () => {
      const result = await providersService.getAll();
      expect(result).toEqual([]);
    });

    it("returns all providers", async () => {
      createProvider(db, { id: "p1", displayName: "P1" });
      createProvider(db, { id: "p2", displayName: "P2" });

      const result = await providersService.getAll();
      expect(result).toHaveLength(2);
    });
  });

  it("keeps an enabled historical provider row out of discovery and execution", async () => {
    const { providersRepo } = await import("./providers.repo");
    const id = LEGACY_COPILOT_PROVIDER_ID;
    createProvider(db, { id, isEnabled: true, displayName: "Historical provider" });
    createProvider(db, { id: "codex", isEnabled: true });
    for (const rows of [
      await providersService.getAll(),
      await providersService.getEnabled(),
      await providersService.getByKind("agent_runtime"),
    ]) {
      expect(rows.map((provider) => provider.id)).toEqual(["codex"]);
    }
    expect(await providersService.getById(id)).toBeNull();
    await expect(providersService.getModels(id)).rejects.toThrow("no longer supported");
    await expect(providersService.getMobileSettings(id)).rejects.toThrow("Unknown provider");
    await expect(providersService.updateRunSettings(id, { fastMode: true })).rejects.toThrow("no longer supported");
    await expect(providersService.update(id, { displayName: "Renamed" })).rejects.toThrow("no longer supported");
    await expect(providersService.enable(id)).rejects.toThrow("no longer supported");
    await expect(providersService.disable(id)).rejects.toThrow("no longer supported");
    await expect(providersService.delete(id)).rejects.toThrow("no longer supported");
    expect(await providersRepo.findById(id)).toMatchObject({ displayName: "Historical provider", isEnabled: true });
  });

  it("refuses to recreate a retired provider on a fresh database", async () => {
    await expect(providersService.create({
      id: LEGACY_COPILOT_PROVIDER_ID, kind: "agent_runtime", displayName: "Historical provider",
    })).rejects.toThrow("no longer supported");
  });

  describe("getById", () => {
    it("returns provider when found", async () => {
      createProvider(db, { id: "p1", displayName: "Provider 1" });

      const result = await providersService.getById("p1");
      expect(result?.displayName).toBe("Provider 1");
    });

    it("returns null when not found (absence rule)", async () => {
      expect(await providersService.getById("nonexistent")).toBeNull();
    });
  });

  describe("getByKind", () => {
    it("returns providers filtered by kind", async () => {
      createProvider(db, { id: "p1", kind: "agent_runtime" });
      createProvider(db, { id: "p2", kind: "llm_runtime" });

      const result = await providersService.getByKind("agent_runtime");
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("p1");
    });
  });

  describe("getEnabled", () => {
    it("returns only enabled providers", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      createProvider(db, { id: "p2", isEnabled: false });

      const result = await providersService.getEnabled();
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("p1");
    });
  });

  describe("create", () => {
    it("creates a new provider", async () => {
      const result = await providersService.create({
        id: "new-provider",
        kind: "agent_runtime",
        displayName: "New Provider",
      });
      expect(result).toBe("new-provider");
    });

    it("returns error if provider already exists", async () => {
      createProvider(db, { id: "p1" });

      await expect(providersService.create({ id: "p1", kind: "agent_runtime", displayName: "Duplicate", })).rejects.toThrow("Provider with this ID already exists");
    });
  });

  describe("update", () => {
    it("updates and returns provider", async () => {
      createProvider(db, { id: "p1", displayName: "Old" });

      const result = await providersService.update("p1", { displayName: "New" });
      expect(result.displayName).toBe("New");
    });

    it("returns error for nonexistent provider", async () => {
      await expect(providersService.update("nonexistent", { displayName: "X" })).rejects.toThrow("Provider not found");
    });
  });

  describe("mobile provider settings", () => {
    beforeEach(async () => {
      const { getRateLimitsForProvider } = await import("./adapters");
      vi.mocked(getRateLimitsForProvider).mockReset();
    });

    it("projects Gemini's advertised permission modes to paired clients", async () => {
      createProvider(db, { id: "antigravity", isEnabled: true });
      vi.spyOn(providersService, "detectInstalled").mockResolvedValue({
        claude: false, codex: false, cursor: false, opencode: false, antigravity: true,
      });
      const { getAccountInfoForProvider } = await import("./adapters");
      vi.mocked(getAccountInfoForProvider).mockResolvedValueOnce({
        account: { type: "antigravity" }, requiresOpenaiAuth: false,
        antigravityPermissionModes: ["default", "plan"],
      });
      const result = await providersService.getMobileSettings("antigravity");
      expect(result.antigravityPermissionModes).toEqual(["default", "plan"]);
      expect(result).not.toHaveProperty("config");
    });

    it("only opts Codex background rate-limit reads into summary mode and leaves full reads compatible", async () => {
      createProvider(db, { id: "codex", isEnabled: true });
      createProvider(db, { id: "claude_code", isEnabled: true });
      const { getRateLimitsForProvider } = await import("./adapters");
      const read = vi.mocked(getRateLimitsForProvider).mockResolvedValue(null);
      await providersService.getRateLimits("codex", "summary");
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ id: "codex" }), "summary");
      await providersService.getRateLimits("codex");
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ id: "codex" }));
      await providersService.getRateLimits("claude_code", "summary");
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ id: "claude_code" }));
    });

    it("keeps device usage bounded and supplies spending and reset expiry without private identifiers", async () => {
      createProvider(db, { id: "codex", isEnabled: true });
      vi.spyOn(providersService, "detectInstalled").mockResolvedValue({ claude: false, codex: true, cursor: false, opencode: false });
      const { getAccountInfoForProvider, getRateLimitsForProvider } = await import("./adapters");
      vi.mocked(getAccountInfoForProvider).mockResolvedValueOnce({ account: null, requiresOpenaiAuth: false });
      const cap = { limit: "100", used: "25.00", remainingPercent: 75, resetsAt: 1_800_000_000 };
      vi.mocked(getRateLimitsForProvider).mockResolvedValueOnce({
        accountId: "private-account", limitId: "codex", ordinaryUsageAllowed: false,
        individualLimit: { ...cap, unit: "usd" },
        rateLimitsByLimitId: {
          codex: { primary: { usedPercent: 97, windowDurationMins: 300 } },
          base_model_inference: { individualLimit: { ...cap, limit: "unlimited" }, spendControlReached: true },
          ...Object.fromEntries(Array.from({ length: 26 }, (_, index) => [`model-${index}`, { individualLimit: cap }])),
        },
        rateLimitResetCredits: { availableCount: 1, credits: [
          { id: "private-credit", status: "available", resetType: "codexRateLimits", grantedAt: 10, expiresAt: 77 },
        ] },
      });
      const settings = await providersService.getMobileSettings("codex");
      expect(getRateLimitsForProvider).toHaveBeenLastCalledWith(expect.objectContaining({ id: "codex" }));
      expect(settings.usage).toMatchObject({
        windows: [{ usedPercent: 97 }], resetCredits: 1, resetCreditsExpireAt: 77, ordinaryUsageAllowed: false,
      });
      expect(settings.usage?.spending).toHaveLength(16);
      expect(settings.usage?.spending?.[0]).toMatchObject({ amount: "$25.00 of $100.00 used", usedPercent: 25 });
      expect(settings.usage?.spending?.[1]).toMatchObject({ group: "Model Reserve", amount: "25.00 credits used", usedPercent: null });
      expect(settings.usage?.spending?.[1]).not.toHaveProperty("reached");
      expect(JSON.stringify(settings)).not.toContain("private-");
    });

    it("projects only display data for Claude and leaves usage out of the Cursor page", async () => {
      createProvider(db, { id: "claude_code", isEnabled: true, config: JSON.stringify({ outputStyle: "Custom style", apiKey: "secret" }) });
      createProvider(db, { id: "cursor", isEnabled: true });
      vi.spyOn(providersService, "detectInstalled").mockResolvedValue({ claude: true, codex: false, cursor: true, opencode: false });
      const { getAccountInfoForProvider, getRateLimitsForProvider } = await import("./adapters");
      vi.mocked(getAccountInfoForProvider).mockResolvedValueOnce({ account: { type: "claude", email: "user@example.test", planType: "Max" },
        requiresOpenaiAuth: false, cli: { version: "2.1.0", channel: "stable", outdated: false, updateMethod: "app", authLoginCommand: "/private/path login" } });
      vi.mocked(getRateLimitsForProvider).mockResolvedValueOnce({ primary: { usedPercent: 99.4, label: "Session limit", resetsAt: 1_800_000_000 } });
      const settings = await providersService.getMobileSettings("claude_code");
      expect(settings).toMatchObject({ id: "claude_code", enabled: true, account: { title: "user@example.test", plan: "Max" },
        cli: { installed: true, version: "2.1.0", updatesWithMains: true }, outputStyle: "Custom style",
        usage: { windows: [{ label: "Session limit", usedPercent: 99.4, resetsAt: 1_800_000_000 }] } });
      expect(settings.cli).not.toHaveProperty("authLoginCommand");
      expect(settings).not.toHaveProperty("config");
      vi.mocked(getAccountInfoForProvider).mockResolvedValueOnce({ account: null, requiresOpenaiAuth: false });
      expect(await providersService.getMobileSettings("cursor")).toMatchObject({ account: null, cli: { installed: true } });
      expect(getRateLimitsForProvider).toHaveBeenCalledTimes(1);
      await expect(providersService.getMobileSettings("arbitrary")).rejects.toThrow("Unknown provider");
    });

    it("changes only Claude output style and restores its inherited setting", async () => {
      createProvider(db, { id: "claude_code", isEnabled: true, config: JSON.stringify({ apiKey: "secret", effortLevel: "high" }) });
      expect(() => providersService.setMobileClaudeOutputStyle({ style: "Concise" })).toThrow("Invalid Claude output style");
      expect(providersService.setMobileClaudeOutputStyle("Concise")).toEqual({ outputStyle: "Concise" });
      expect((await providersService.getById("claude_code"))?.config).toEqual({ apiKey: "secret", effortLevel: "high", outputStyle: "Concise" });
      expect(providersService.setMobileClaudeOutputStyle(null)).toEqual({ outputStyle: null });
      expect((await providersService.getById("claude_code"))?.config).toEqual({ apiKey: "secret", effortLevel: "high" });
      await providersService.disable("claude_code");
      expect(() => providersService.setMobileClaudeOutputStyle("Concise")).toThrow("Claude is not enabled");
    });
  });

  describe("updateRunSettings", () => {
    it("writes effortLevel + thinkingMode for Claude and turns ultracode off", async () => {
      createProvider(db, {
        id: "claude_code",
        config: JSON.stringify({ apiKey: "secret", ultracode: true, effortLevel: "medium", thinkingMode: true }),
      });
      const updated = await providersService.updateRunSettings("claude_code", { effortLevel: "high" });
      expect(updated.config).toMatchObject({
        apiKey: "secret",
        effortLevel: "high",
        thinkingMode: true,
        ultracode: false,
      });
    });

    it("stores Codex's effort as modelReasoningEffort", async () => {
      createProvider(db, { id: "codex", config: JSON.stringify({ sandboxMode: "workspace-write" }) });
      const updated = await providersService.updateRunSettings("codex", { effortLevel: "low" });
      expect(updated.config).toMatchObject({
        sandboxMode: "workspace-write",
        modelReasoningEffort: "low",
        thinkingMode: true,
      });
      expect(updated.config).not.toHaveProperty("effortLevel");
    });

    it.each(["off", "FutureLevel"])("preserves Pi's CLI thinking level %j on paired devices", async (effortLevel) => {
      createProvider(db, { id: "pi" });
      const updated = await providersService.updateRunSettings("pi", { effortLevel });
      expect(updated.config?.effortLevel).toBe(effortLevel);
    });

    it.each(["ultra", "future-effort", "FutureEffort"])(
      "preserves Codex's app-server effort %j in paired-device settings",
      async (effortLevel) => {
        createProvider(db, { id: "codex" });
        const updated = await providersService.updateRunSettings("codex", { effortLevel });
        expect(updated.config).toMatchObject({ modelReasoningEffort: effortLevel, thinkingMode: true });
        expect((await providersService.getById("codex"))?.config).toEqual(updated.config);
      },
    );

    it.each([123, true, null, [], {}].map((effortLevel) => ({ effortLevel })))("rejects a non-string effort $effortLevel", async ({ effortLevel }) => {
      createProvider(db, { id: "codex" });
      await expect(providersService.updateRunSettings("codex", {
        effortLevel: effortLevel as never,
      })).rejects.toThrow(/effort level/);
      expect((await providersService.getById("codex"))?.config).toBeNull();
    });

    it("clears the level when reasoning is turned off", async () => {
      createProvider(db, {
        id: "claude_code",
        config: JSON.stringify({ effortLevel: "high", thinkingMode: true }),
      });
      const updated = await providersService.updateRunSettings("claude_code", { effortLevel: "" });
      expect(updated.config).not.toHaveProperty("effortLevel");
      expect(updated.config).toMatchObject({ thinkingMode: false });
    });

    it("rejects unknown effort levels", async () => {
      createProvider(db, { id: "claude_code" });
      await expect(
        providersService.updateRunSettings("claude_code", { effortLevel: "ludicrous" }),
      ).rejects.toThrow(/Unknown effort level/);
    });

    it("writes the permission mode under each provider's own key", async () => {
      createProvider(db, { id: "claude_code" });
      createProvider(db, { id: "codex" });
      createProvider(db, { id: "cursor" });
      expect(
        (await providersService.updateRunSettings("claude_code", { permissionMode: "acceptEdits" })).config,
      ).toMatchObject({ permissionMode: "acceptEdits" });
      expect(
        (await providersService.updateRunSettings("codex", { permissionMode: "read-only" })).config,
      ).toMatchObject({ sandboxMode: "read-only" });
      expect(
        (await providersService.updateRunSettings("cursor", { permissionMode: "plan" })).config,
      ).toMatchObject({ mode: "plan" });
    });

    it("rejects a permission mode the provider does not have", async () => {
      createProvider(db, { id: "cursor" });
      await expect(
        providersService.updateRunSettings("cursor", { permissionMode: "dontAsk" }),
      ).rejects.toThrow(/Unknown permission mode/);
    });

    it("maps fast mode to Codex's service tier and a boolean elsewhere", async () => {
      createProvider(db, { id: "codex" });
      createProvider(db, { id: "claude_code" });
      expect(
        (await providersService.updateRunSettings("codex", { fastMode: true })).config,
      ).toMatchObject({ serviceTier: "fast" });
      expect(
        (await providersService.updateRunSettings("codex", { fastMode: false })).config,
      ).not.toHaveProperty("serviceTier");
      expect(
        (await providersService.updateRunSettings("claude_code", { fastMode: true })).config,
      ).toMatchObject({ fastMode: true });
    });

    it("keeps Codex's goal and plan modes mutually exclusive", async () => {
      createProvider(db, { id: "codex", config: JSON.stringify({ planMode: true }) });
      expect(
        (await providersService.updateRunSettings("codex", { goalMode: true })).config,
      ).toMatchObject({ goalMode: true, planMode: false });
      expect(
        (await providersService.updateRunSettings("codex", { planMode: true })).config,
      ).toMatchObject({ goalMode: false, planMode: true });
    });

    it("refuses goal and plan toggles outside Codex", async () => {
      createProvider(db, { id: "claude_code" });
      await expect(
        providersService.updateRunSettings("claude_code", { goalMode: true }),
      ).rejects.toThrow(/Codex/);
      await expect(
        providersService.updateRunSettings("claude_code", { planMode: true }),
      ).rejects.toThrow(/Codex/);
    });

    it("throws for a missing provider", async () => {
      await expect(
        providersService.updateRunSettings("nope", { effortLevel: "high" }),
      ).rejects.toThrow("Provider not found");
    });
  });

  describe("Codex voice preferences", () => {
    it("keeps the legacy local voice intact when Codex confirms an account voice", async () => {
      createProvider(db, { id: "codex", isEnabled: true, config: JSON.stringify({ realtimeVoice: "cove" }) });
      vi.mocked(selectRealtimeVoiceForProvider).mockImplementationOnce(async () => {
        await providersService.update("codex", { config: { realtimeVoice: "cove", voiceOrbColor: "rose" } });
        return "account";
      });

      const changed = await providersService.updateRunSettings("codex", { realtimeVoice: "maple", fastMode: true });
      expect(changed.config).toMatchObject({ realtimeVoice: "maple", serviceTier: "fast", voiceOrbColor: "rose" });
      expect((await providersService.getById("codex"))?.config).toMatchObject({
        realtimeVoice: "cove", serviceTier: "fast", voiceOrbColor: "rose",
      });
    });

    it("keeps a legacy selection local and returns it to older paired clients in the voice catalog", async () => {
      createProvider(db, { id: "codex", isEnabled: true });
      vi.mocked(selectRealtimeVoiceForProvider).mockResolvedValueOnce("local");
      vi.mocked(listRealtimeVoicesForProvider).mockResolvedValueOnce({ voices: ["cove", "maple"], defaultVoice: "cove" });

      const changed = await providersService.updateRunSettings("codex", { realtimeVoice: "maple" });
      expect(changed.config?.realtimeVoice).toBe("maple");
      expect((await providersService.getById("codex"))?.config?.realtimeVoice).toBe("maple");
      await expect(providersService.getRealtimeVoices("codex")).resolves.toEqual({
        voices: ["cove", "maple"], defaultVoice: "maple",
      });
    });
  });

  describe("providerForPairedDevice", () => {
    it("keeps run settings and drops credentials", async () => {
      createProvider(db, {
        id: "claude_code",
        config: JSON.stringify({
          apiKey: "secret",
          baseUrl: "http://internal",
          timeout: 5,
          effortLevel: "high",
          thinkingMode: true,
          permissionMode: "auto",
          fastMode: true,
        }),
      });
      const provider = await providersService.getById("claude_code");
      const view = providerForPairedDevice(provider!);
      expect(view.config).toEqual({
        effortLevel: "high",
        thinkingMode: true,
        permissionMode: "auto",
        fastMode: true,
      });
    });

    it("projects a confirmed voice on writes and uses the catalog as the source for reads", async () => {
      createProvider(db, { id: "codex", config: JSON.stringify({ apiKey: "secret", realtimeVoice: "cove" }) });
      const provider = (await providersService.getById("codex"))!;

      expect(providerForPairedDevice(provider).config).toEqual({});
      expect(providerForPairedDevice(provider, true).config).toEqual({ realtimeVoice: "cove" });
    });
  });

  describe("delete", () => {
    it("deletes a provider", async () => {
      createProvider(db, { id: "p1" });

      await providersService.delete("p1");

      expect(await providersService.getById("p1")).toBeNull();
    });
  });

  describe("enable", () => {
    it("enables a provider", async () => {
      createProvider(db, { id: "p1", isEnabled: false });

      await providersService.enable("p1");

      const check = await providersService.getById("p1");
      expect(check?.isEnabled).toBe(true);
    });
  });

  describe("disable", () => {
    it("disables a provider", async () => {
      createProvider(db, { id: "p1", isEnabled: true });

      await providersService.disable("p1");

      const check = await providersService.getById("p1");
      expect(check?.isEnabled).toBe(false);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Adapter-backed queries
  // ─────────────────────────────────────────────────────────────
  describe("getModels", () => {
    it("returns models for enabled provider", async () => {
      createProvider(db, { id: "p1", isEnabled: true });

      const result = await providersService.getModels("p1");
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("gpt-4");
    });

    it("returns error for nonexistent provider", async () => {
      await expect(providersService.getModels("nonexistent")).rejects.toThrow("Provider not found");
    });

    it("returns error for disabled provider", async () => {
      createProvider(db, { id: "p1", isEnabled: false });

      await expect(providersService.getModels("p1")).rejects.toThrow("Provider is not enabled");
    });
  });

  describe("getCommands", () => {
    it("returns commands for enabled provider", async () => {
      createProvider(db, { id: "p1", isEnabled: true });

      const result = await providersService.getCommands("p1");
      expect(result).toHaveLength(1);
    });

    it("returns error for disabled provider", async () => {
      createProvider(db, { id: "p1", isEnabled: false });

      await expect(providersService.getCommands("p1")).rejects.toThrow("Provider is not enabled");
    });
  });

  describe("getSkills", () => {
    it("registers discovered global SKILL.md files for the document viewer", async () => {
      createProvider(db, { id: "skill-doc-provider", isEnabled: true });
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mains-skill-document-"));
      const skillPath = path.join(directory, "SKILL.md");
      try {
        await fs.writeFile(skillPath, "# Skill document");
        const { listSkillsForProvider } = await import("./adapters");
        vi.mocked(listSkillsForProvider).mockResolvedValueOnce([{ name: "skill", path: skillPath }]);
        const result = await providersService.getSkills("skill-doc-provider");
        expect(result).toEqual([{ name: "skill", path: skillPath }]);
        expect(isDiscoveredSkillDocument(await fs.realpath(skillPath))).toBe(true);
      } finally {
        await rememberSkillDocuments("skill-doc-provider", undefined, []);
        await fs.rm(directory, { recursive: true, force: true });
      }
    });

    it("returns skills for enabled provider", async () => {
      createProvider(db, { id: "p1", isEnabled: true });

      const result = await providersService.getSkills("p1");
      expect(result).toHaveLength(1);
    });

    it("returns error for nonexistent provider", async () => {
      await expect(providersService.getSkills("nonexistent")).rejects.toThrow("Provider not found");
    });

    it("returns error for disabled provider", async () => {
      createProvider(db, { id: "p1", isEnabled: false });

      await expect(providersService.getSkills("p1")).rejects.toThrow("Provider is not enabled");
    });
  });

  describe("getInstalledPlugins", () => {
    it("uses the installed-only adapter surface", async () => {
      createProvider(db, { id: "p1", isEnabled: true });

      const result = await providersService.getInstalledPlugins("p1");

      expect(result.marketplaces[0].plugins[0]).toMatchObject({
        id: "figma@installed",
        installed: true,
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Missing branch: getCommands nonexistent provider
  // ─────────────────────────────────────────────────────────────
  describe("getCommands (additional)", () => {
    it("returns error for nonexistent provider", async () => {
      await expect(providersService.getCommands("nonexistent")).rejects.toThrow("Provider not found");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Catch block coverage via repo failures
  // ─────────────────────────────────────────────────────────────
  describe("error handling (catch blocks)", () => {
    it("getAll returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "findAll").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.getAll()).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("getById returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "findById").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.getById("p1")).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("getByKind returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "findByKind").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.getByKind("agent_runtime")).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("getEnabled returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "findEnabled").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.getEnabled()).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("create returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "findById").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.create({ id: "fail-provider", kind: "agent_runtime", displayName: "Fail", })).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("update returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "update").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.update("p1", { displayName: "X" })).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("delete returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "delete").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.delete("p1")).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("enable returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "setEnabled").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.enable("p1")).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("disable returns error on repo failure", async () => {
      const { providersRepo } = await import("./providers.repo");
      const spy = vi.spyOn(providersRepo, "setEnabled").mockRejectedValueOnce(new Error("db error"));

      await expect(providersService.disable("p1")).rejects.toThrow("db error");

      spy.mockRestore();
    });

    it("getModels returns error.message when error is an Error instance", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      const { listModelsForProvider } = await import("./adapters");
      const mockFn = vi.mocked(listModelsForProvider);
      mockFn.mockRejectedValueOnce(new Error("Model fetch failed"));

      await expect(providersService.getModels("p1")).rejects.toThrow("Model fetch failed");
    });

    it("getModels returns generic message when error is not an Error instance", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      const { listModelsForProvider } = await import("./adapters");
      const mockFn = vi.mocked(listModelsForProvider);
      mockFn.mockRejectedValueOnce("string error");

      await expect(providersService.getModels("p1")).rejects.toBe("string error");
    });

    it("getCommands returns error.message when error is an Error instance", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      const { listCommandsForProvider } = await import("./adapters");
      const mockFn = vi.mocked(listCommandsForProvider);
      mockFn.mockRejectedValueOnce(new Error("Command fetch failed"));

      await expect(providersService.getCommands("p1")).rejects.toThrow("Command fetch failed");
    });

    it("getCommands returns generic message when error is not an Error instance", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      const { listCommandsForProvider } = await import("./adapters");
      const mockFn = vi.mocked(listCommandsForProvider);
      mockFn.mockRejectedValueOnce("string error");

      await expect(providersService.getCommands("p1")).rejects.toBe("string error");
    });

    it("getSkills returns error.message when error is an Error instance", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      const { listSkillsForProvider } = await import("./adapters");
      const mockFn = vi.mocked(listSkillsForProvider);
      mockFn.mockRejectedValueOnce(new Error("Skill fetch failed"));

      await expect(providersService.getSkills("p1")).rejects.toThrow("Skill fetch failed");
    });

    it("getSkills returns generic message when error is not an Error instance", async () => {
      createProvider(db, { id: "p1", isEnabled: true });
      const { listSkillsForProvider } = await import("./adapters");
      const mockFn = vi.mocked(listSkillsForProvider);
      mockFn.mockRejectedValueOnce("string error");

      await expect(providersService.getSkills("p1")).rejects.toBe("string error");
    });
  });
});
