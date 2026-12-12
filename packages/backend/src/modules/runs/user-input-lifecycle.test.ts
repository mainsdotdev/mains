import { afterEach, describe, expect, it, vi } from "vitest";
import { createApprovalLifecycle, type ApprovalLease } from "./user-input-lifecycle";

afterEach(() => vi.useRealTimers());

describe("approval presentation revisions", () => {
  it("binds unchecked actions to one live decision across devices and denies on expiry", async () => {
    vi.useFakeTimers();
    const settled = vi.fn();
    const lifecycle = createApprovalLifecycle({ pending: vi.fn(), settled });
    const request = { requestId: "unchecked", runId: "run", kind: "tool_approval" as const, toolName: "Bash",
      timestamp: Date.now(), autoModeUnchecked: true, defaultToNo: true, suppressAlwaysAllowRule: true };
    const reply = lifecycle.request(request);
    const [phone] = lifecycle.list("run");
    const [computer] = lifecycle.list("run");
    const allow = { requestId: phone.requestId, approved: true };
    expect(() => lifecycle.respond(allow)).toThrow("changed");
    lifecycle.respond({ ...allow, approvalToken: phone.approvalToken, answer: "acceptForSession" });
    await expect(reply).resolves.toEqual(allow);
    expect(() => lifecycle.respond({ ...allow, approvalToken: computer.approvalToken, approved: false })).toThrow();
    expect(settled).toHaveBeenCalledTimes(1);

    const next = lifecycle.request(request);
    const [fresh] = lifecycle.list("run");
    expect(() => lifecycle.respond({ ...allow, approvalToken: phone.approvalToken })).toThrow("changed");
    vi.advanceTimersByTime(300_000);
    await expect(next).resolves.toMatchObject({ approved: false });
    expect(() => lifecycle.respond({ ...allow, approvalToken: fresh.approvalToken })).toThrow();
    expect(lifecycle.list("run")).toEqual([]);
  });

  it("retires old notification leases before publishing a changed patch", async () => {
    const leases: ApprovalLease[] = [];
    const lifecycle = createApprovalLifecycle({ pending: (lease) => { leases.push(lease); }, settled: vi.fn() });
    const pending = lifecycle.request({ requestId: "patch", runId: "run", kind: "tool_approval", toolName: "Edit", timestamp: 1 });
    const oldNote = { close: vi.fn() };
    leases[0].attach(oldNote);
    lifecycle.update("patch", { toolInput: { diff: "updated" } });
    expect(oldNote.close).toHaveBeenCalledOnce();
    expect(leases[0].current()).toBe(false);
    expect(leases[1].current()).toBe(true);
    const newNote = { close: vi.fn() };
    leases[1].attach(newNote);
    const lateOldNote = { close: vi.fn() };
    leases[0].attach(lateOldNote);
    expect(lateOldNote.close).toHaveBeenCalledOnce();
    expect(newNote.close).not.toHaveBeenCalled();
    lifecycle.cancel("patch");
    await expect(pending).resolves.toMatchObject({ approved: false });
    expect(newNote.close).toHaveBeenCalledOnce();
  });

  it("does not refresh an expired request or extend its original timer", async () => {
    vi.useFakeTimers();
    const shown = vi.fn();
    const lifecycle = createApprovalLifecycle({ pending: shown, settled: vi.fn() });
    const pending = lifecycle.request({ requestId: "patch", runId: "run", kind: "tool_approval", toolName: "Edit", timestamp: Date.now(), autoResolutionMs: 100 });
    vi.advanceTimersByTime(70);
    lifecycle.update("patch", { toolInput: { diff: "updated" } });
    vi.advanceTimersByTime(30);
    await expect(pending).resolves.toMatchObject({ approved: false });
    expect(lifecycle.update("patch", { toolInput: { diff: "late" } })).toBe(false);
    expect(shown).toHaveBeenCalledTimes(2);
  });
});
