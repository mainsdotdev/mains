import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { PrWatchEvent } from "@mains/contracts/pull-requests";
import { registerEventSink } from "../../ipc-kit/event-bus";
import { pullRequestWatchService as watch } from "./pull-request-watch";
import type { PrWatchSnapshot } from "./sources/source.types";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  getRun: vi.fn(),
  leaseCurrent: vi.fn(),
  path: vi.fn(),
}));
vi.mock("../../runtime/backend-runtime", () => ({ getBackendRuntime: () => ({ getPath: mocks.path }) }));
vi.mock("../runs", () => ({ runsService: { getRunById: mocks.getRun } }));
vi.mock("./sources/source.factory", () => ({
  leasePrSource: async () => ({ source: { getWatchSnapshot: mocks.snapshot }, current: mocks.leaseCurrent }),
}));

const ref = { owner: "Acme", repo: "Widget", number: 176 };
const initial: PrWatchSnapshot = { title: "Release prep", headOid: "head-1", ciFailed: true, state: "open", reviews: [] };
const tick = () => vi.advanceTimersByTimeAsync(120_000);
const review = (id: string, age = 0) => ({
  id, submittedAt: new Date(Date.now() - age).toISOString(), author: "octocat",
});
let directory: string;
let off: () => void;
let events: PrWatchEvent[];
const notifications = () => events.flatMap((event) => event.notification ? [event.notification] : []);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "mains-pr-watch-"));
  mocks.path.mockReturnValue(directory);
  mocks.leaseCurrent.mockReturnValue(true);
  mocks.getRun.mockResolvedValue({ accountId: "default", isReplica: false, isArchived: false });
  mocks.snapshot.mockResolvedValue(initial);
  events = [];
  off = registerEventSink({
    kind: "test",
    send(channel, payload) {
      if (channel === CHANNELS.pullRequests.watchUpdated) events.push(payload as PrWatchEvent);
    },
  });
  watch.start();
});

afterEach(async () => {
  await watch.stop();
  off();
  fs.rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("GitHub pull request watches", () => {
  it("opens the original chat for new failures and reviews without replaying the baseline or repeating alerts", async () => {
    const oldReview = review("existing", 60_000);
    mocks.snapshot.mockResolvedValue({ ...initial, reviews: [oldReview] });
    await expect(watch.set({ ...ref, watching: true, runId: "original" })).resolves.toEqual({ runId: "original" });
    expect(watch.get({ ...ref, owner: "acme" })).toEqual({ runId: "original" });
    await expect(watch.set({ ...ref, watching: true, runId: "other" })).resolves.toEqual({ runId: "original" });
    await tick();
    expect(notifications()).toEqual([]);

    const newReview = review("new");
    mocks.snapshot.mockResolvedValue({ ...initial, headOid: "head-2", reviews: [oldReview, newReview, newReview] });
    await tick();
    expect(notifications()).toMatchObject([
      { runId: "original", title: "Pull request CI failed" },
      { runId: "original", title: "New pull request review from octocat" },
    ]);
    await tick();
    await watch.stop();
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(notifications()).toHaveLength(2);

    mocks.snapshot.mockResolvedValue({ ...initial, headOid: "head-2", ciFailed: false });
    await tick();
    mocks.snapshot.mockResolvedValue({ ...initial, headOid: "head-2" });
    await tick();
    expect(notifications().map((item) => item.title)).toEqual([
      "Pull request CI failed", "New pull request review from octocat", "Pull request CI failed",
    ]);
  });

  it("discards a poll that finishes after unwatching and automatically retires a merged PR", async () => {
    await watch.set({ ...ref, watching: true, runId: "original" });
    let resolve: (snapshot: PrWatchSnapshot) => void = () => {};
    mocks.snapshot.mockReturnValueOnce(new Promise<PrWatchSnapshot>((done) => { resolve = done; }));
    await tick();
    expect(mocks.snapshot).toHaveBeenCalledTimes(2);
    await watch.set({ ...ref, watching: false });
    await watch.set({ ...ref, watching: true, runId: "replacement" });
    resolve({ ...initial, headOid: "head-2", reviews: [review("old-poll")] });
    await vi.advanceTimersByTimeAsync(0);
    expect(watch.get(ref)).toEqual({ runId: "replacement" });
    expect(notifications()).toEqual([]);

    mocks.snapshot.mockResolvedValue({ ...initial, state: "merged" });
    await tick();
    expect(watch.get(ref)).toBeNull();
  });

  it("skips events from between sessions and resumes alerting for fresh events after restart", async () => {
    mocks.snapshot.mockResolvedValue({ ...initial, ciFailed: false });
    await watch.set({ ...ref, watching: true, runId: "chat" });
    await watch.stop();
    await tick();
    const oldReview = review("while-closed");
    await tick();

    const offlineFailure = { ...initial, headOid: "while-closed", reviews: [oldReview] };
    mocks.snapshot.mockResolvedValue(offlineFailure);
    watch.start();
    const reopenedAt = new Date().toISOString();
    await vi.advanceTimersByTimeAsync(0);
    expect(watch.get(ref)).toEqual({ runId: "chat" });
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.any(Object), reopenedAt, expect.any(AbortSignal));
    expect(notifications()).toEqual([]);

    await tick();
    expect(notifications()).toEqual([]);
    const latestReview = review("after-restart");
    mocks.snapshot.mockResolvedValue({
      ...offlineFailure, headOid: "after-restart", reviews: [oldReview, latestReview],
    });
    await tick();
    expect(notifications()).toMatchObject([
      { runId: "chat", title: "Pull request CI failed" },
      { runId: "chat", title: "New pull request review from octocat" },
    ]);
  });

  it("keeps the checkpoint when the GitHub credential is retired mid-poll", async () => {
    await watch.set({ ...ref, watching: true, runId: "chat" });
    mocks.snapshot.mockImplementationOnce(async () => {
      mocks.leaseCurrent.mockReturnValue(false);
      return { ...initial, headOid: "head-2", reviews: [review("new")] };
    });
    await tick();
    expect(notifications()).toEqual([]);

    mocks.leaseCurrent.mockReturnValue(true);
    mocks.snapshot.mockResolvedValue({ ...initial, headOid: "head-2", reviews: [review("new")] });
    await tick();
    expect(notifications()).toHaveLength(2);
  });
});
