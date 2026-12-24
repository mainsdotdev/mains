vi.mock("../bridge", () => ({ assertOwnedRecord: vi.fn() }));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";

vi.mock("./pulse.repo", () => ({
  pulseRepo: {
    create: vi.fn(),
    findById: vi.fn(),
    update: vi.fn(),
    claimNextRun: vi.fn(),
    markRun: vi.fn(),
    findNextScheduled: vi.fn().mockReturnValue(undefined),
    findDueActive: vi.fn().mockReturnValue([]),
  },
}));
vi.mock("../runs/runs.service", () => ({
  runsService: { executeRun: vi.fn().mockResolvedValue({ runId: "run-1" }) },
}));
vi.mock("../appSettings", () => ({
  appSettingsService: {
    getSettings: vi.fn().mockResolvedValue({ activeSpaceId: null }),
  },
}));
vi.mock("../space", () => ({
  spaceService: { getAll: vi.fn().mockResolvedValue([]) },
}));

import { pulseService } from "./pulse.service";
import { pulseRepo } from "./pulse.repo";
import { runsService } from "../runs/runs.service";
import { spaceService } from "../space";

function makePulse(overrides: Record<string, unknown> = {}) {
  return {
    id: "pulse-1",
    accountId: "default",
    workspaceId: "ws-1",
    collectionId: null,
    mode: "developer",
    providerId: "claude_code",
    model: "sonnet",
    title: "Digest",
    prompt: "Summarize",
    frequency: "daily",
    dayOfWeek: null,
    hour: 9,
    minute: 0,
    timezone: "Europe/Istanbul",
    thinkingMode: false,
    effortLevel: null,
    isActive: true,
    ...overrides,
  };
}

const space = (id: string, providerId: string, mode: string) => ({
  id,
  accountId: "default",
  providerId,
  mode,
  isArchived: false,
});

describe("pulseService.executePulse — space resolution by the pulse's mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(runsService.executeRun).mockResolvedValue({ runId: "run-1" });
    vi.mocked(pulseRepo.findNextScheduled).mockReturnValue(undefined as never);
  });

  it("runs a developer pulse in its workspace under a developer space", async () => {
    vi.mocked(pulseRepo.findById).mockReturnValue(makePulse() as never);
    vi.mocked(spaceService.getAll).mockResolvedValue([
      space("sp-chat", "claude_code", "chat"),
      space("sp-dev", "claude_code", "developer"),
    ] as never);

    await pulseService.executePulse("pulse-1");

    const payload = vi.mocked(runsService.executeRun).mock.calls[0][0];
    expect(payload.spaceId).toBe("sp-dev");
    expect(payload.mode).toBe("developer");
    expect(payload.workspaceId).toBe("ws-1");
    expect(payload.collectionId).toBeUndefined();
  });

  it.each([
    [PROVIDER_IDS.antigravity, "high"], [PROVIDER_IDS.antigravity, "NativeEffort"], [PROVIDER_IDS.antigravity, null],
    [PROVIDER_IDS.pi, "off"], [PROVIDER_IDS.pi, "NativeEffort"], [PROVIDER_IDS.pi, null],
  ] as const)("runs a %s Code pulse with saved effort %j", async (providerId, effortLevel) => {
    const input = {
      ...makePulse(), mode: "developer" as const, frequency: "daily" as const,
      providerId, model: "hydrogen", thinkingMode: !!effortLevel, effortLevel,
    };
    vi.mocked(pulseRepo.create).mockReturnValue(input as never);
    const saved = pulseService.create("default", input);
    vi.mocked(pulseRepo.findById).mockReturnValue(saved);
    vi.mocked(spaceService.getAll).mockResolvedValue([space("sp-agy", providerId, "developer")] as never);
    await pulseService.executePulse(saved.id);

    expect(vi.mocked(runsService.executeRun).mock.calls[0][0]).toMatchObject({
      providerId, model: "hydrogen", mode: "developer", spaceId: "sp-agy", workspaceId: "ws-1",
      configSnapshot: { thinkingMode: !!effortLevel, effortLevel: effortLevel ?? "" },
    });
  });

  it.each(["work", "chat"])("rejects switching a %s pulse to Antigravity", (mode) => {
    vi.mocked(pulseRepo.findById).mockReturnValue(makePulse({ mode, workspaceId: null }) as never);
    expect(() => pulseService.update("pulse-1", { providerId: PROVIDER_IDS.antigravity }))
      .toThrow("antigravity pulses support developer");
    expect(pulseRepo.update).not.toHaveBeenCalled();
  });

  it.each(["ultra", "FutureEffort"])("updates and executes a Codex pulse with effort %j", async (effortLevel) => {
    const saved = makePulse({ providerId: "codex", model: "server-model" });
    const updated = { ...saved, effortLevel };
    vi.mocked(pulseRepo.findById).mockReturnValue(saved as never);
    vi.mocked(pulseRepo.update).mockReturnValue(updated as never);
    expect(pulseService.update(saved.id, { effortLevel })).toEqual(updated);

    vi.mocked(pulseRepo.findById).mockReturnValue(updated as never);
    vi.mocked(spaceService.getAll).mockResolvedValue([space("sp-codex", "codex", "developer")] as never);
    await pulseService.executePulse(saved.id);
    expect(vi.mocked(runsService.executeRun).mock.calls[0][0]).toMatchObject({
      providerId: "codex", model: "server-model", configSnapshot: { modelReasoningEffort: effortLevel },
    });
  });

  it("checks the saved effort against the new provider when updating a pulse", () => {
    vi.mocked(pulseRepo.findById).mockReturnValue(makePulse({ providerId: "codex", effortLevel: "ultra" }) as never);
    expect(() => pulseService.update("pulse-1", { providerId: "claude_code" })).toThrow("Invalid effortLevel: ultra");
    expect(pulseRepo.update).not.toHaveBeenCalled();
  });

  it("uses a standalone Pulse's saved timezone and recalculates after a schedule-only edit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-12T12:00:00Z"));
    try {
      const schedule = { startDate: "2027-01-11", interval: 2, daysOfWeek: [1, 4] };
      const input = {
        ...makePulse(), mode: "developer" as const, frequency: "weekly" as const,
        dayOfWeek: 1, schedule, scheduleEnabled: true,
      };
      vi.mocked(pulseRepo.create).mockReturnValue(input as never);
      const saved = pulseService.create("default", input);
      expect(pulseRepo.create).toHaveBeenCalledWith("default", input, new Date("2027-01-14T06:00:00Z"), undefined);

      vi.mocked(pulseRepo.findById).mockReturnValue(saved);
      const patch = { schedule: { ...schedule, daysOfWeek: [1] } };
      pulseService.update(saved.id, patch);
      expect(pulseRepo.update).toHaveBeenCalledWith(saved.id, patch, new Date("2027-01-25T06:00:00Z"));

      vi.mocked(spaceService.getAll).mockResolvedValue([space("sp-dev", "claude_code", "developer")] as never);
      await pulseService.executePulse(saved.id);
      expect(pulseRepo.claimNextRun).toHaveBeenCalledWith(saved.id, new Date("2027-01-14T06:00:00Z"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a work pulse workspace-less with its collection under a work space", async () => {
    vi.mocked(pulseRepo.findById).mockReturnValue(
      makePulse({ mode: "work", workspaceId: null, collectionId: "col-1" }) as never,
    );
    vi.mocked(spaceService.getAll).mockResolvedValue([
      space("sp-dev", "claude_code", "developer"),
      space("sp-work", "claude_code", "work"),
    ] as never);

    await pulseService.executePulse("pulse-1");

    const payload = vi.mocked(runsService.executeRun).mock.calls[0][0];
    expect(payload.spaceId).toBe("sp-work");
    expect(payload.mode).toBe("work");
    expect(payload.workspaceId).toBeUndefined();
    expect(payload.collectionId).toBe("col-1");
  });

  it("dispatches the saved mode when the provider's only space has another default", async () => {
    vi.mocked(pulseRepo.findById).mockReturnValue(
      makePulse({ mode: "chat", workspaceId: null }) as never,
    );
    vi.mocked(spaceService.getAll).mockResolvedValue([
      space("sp-dev", "claude_code", "developer"),
    ] as never);

    await pulseService.executePulse("pulse-1");
    expect(runsService.executeRun).toHaveBeenCalledWith(expect.objectContaining({
      spaceId: "sp-dev", mode: "chat", workspaceId: undefined,
    }));
  });

  it("fails when the account has no space for the scheduled provider", async () => {
    vi.mocked(pulseRepo.findById).mockReturnValue(makePulse() as never);
    vi.mocked(spaceService.getAll).mockResolvedValue([
      space("sp-other-provider", "codex", "developer"),
      { ...space("sp-other-account", "claude_code", "developer"), accountId: "other" },
    ] as never);
    await expect(pulseService.executePulse("pulse-1")).rejects.toThrow(
      'No space is available for provider "claude_code"',
    );
    expect(runsService.executeRun).not.toHaveBeenCalled();
  });
});
