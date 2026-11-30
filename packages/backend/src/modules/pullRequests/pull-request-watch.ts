import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { CHANNELS } from "@mains/contracts/channels";
import {
  canonicalPrRef, pullRequestKey,
  type PrRefInput, type PrWatch, type PrWatchEvent, type SetPrWatchInput,
} from "@mains/contracts/pull-requests";
import { emit } from "../../ipc-kit/event-bus";
import { getBackendRuntime } from "../../runtime/backend-runtime";
import { createSchedulerLifecycle } from "../../runtime/scheduler-lifecycle";
import { ACCOUNT_ID } from "../account/account.constants";
import { runsService } from "../runs";
import { leasePrSource } from "./sources/source.factory";
import type { PrWatchSnapshot } from "./sources/source.types";

const POLL_MS = 120_000;
const REVIEW_OVERLAP_MS = 5 * 60_000;
const POLL_CONCURRENCY = 4;
const REPO_PART = /^[a-z\d_.-]{1,100}$/i;

interface WatchEntry extends PrWatch {
  ref: PrRefInput;
  headOid: string;
  ciFailed: boolean;
  since: string;
  reviews: { id: string; submittedAt: string }[];
}

function watchRef(ref: PrRefInput): PrRefInput {
  if (!ref || (ref.provider !== undefined && ref.provider !== "github") ||
      typeof ref.owner !== "string" || !REPO_PART.test(ref.owner) ||
      typeof ref.repo !== "string" || !REPO_PART.test(ref.repo) ||
      !Number.isInteger(ref.number) || ref.number <= 0 || ref.number > 0x7fffffff) {
    throw new Error("A valid GitHub pull request is required");
  }
  return canonicalPrRef(ref);
}

function readWatches(file: string): Map<string, WatchEntry> {
  let contents: string;
  try {
    contents = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const { version, watches } = JSON.parse(contents) as { version?: number; watches?: WatchEntry[] };
  if (version !== 1 || !Array.isArray(watches)) {
    throw new Error("Invalid pull request watch file");
  }
  return new Map(watches.map((entry) => {
    const ref = watchRef(entry.ref);
    if (typeof entry.runId !== "string" || !entry.runId ||
        typeof entry.headOid !== "string" || typeof entry.ciFailed !== "boolean" ||
        !Number.isFinite(Date.parse(entry.since)) || !Array.isArray(entry.reviews) ||
        !entry.reviews.every((review) => typeof review?.id === "string" &&
          Number.isFinite(Date.parse(review.submittedAt)))) {
      throw new Error("Invalid pull request watch checkpoint");
    }
    return [pullRequestKey(ref), { ...entry, ref }];
  }));
}

const lifecycle = createSchedulerLifecycle<PrWatch>();
const pendingWatches = new Map<string, Promise<PrWatch | null>>();
const restoredWatches = new WeakSet<WatchEntry>();
let entries = new Map<string, WatchEntry>();
let storagePath: string | undefined;
let shutdown = new AbortController();
let sessionStartedAt = 0;
let nextSetupId = 0;

function changeWatch(key: string, next: WatchEntry | null) {
  if (!storagePath) throw new Error("Pull request watch storage is unavailable");
  const updated = new Map(entries);
  if (next) updated.set(key, next);
  else updated.delete(key);
  const temp = storagePath + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: 1, watches: [...updated.values()] }), { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, storagePath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  entries = updated;
}

function publish(event: PrWatchEvent) {
  emit(CHANNELS.pullRequests.watchUpdated, event, { runId: event.notification?.runId, excludeDevices: true });
}

async function canWatchRun(runId: string) {
  const run = await runsService.getRunById(runId);
  return !!run && run.accountId === ACCOUNT_ID && !run.isReplica && !run.isArchived;
}

function reviewWindow(startedAt: number) {
  return new Date(startedAt - REVIEW_OVERLAP_MS).toISOString();
}

function checkpoint(
  ref: PrRefInput, runId: string, snapshot: PrWatchSnapshot, since: string, previous?: WatchEntry,
): WatchEntry {
  const reviews = new Map((previous?.reviews ?? []).map((review) => [review.id, review]));
  const cutoff = Date.parse(since);
  for (const { id, submittedAt } of snapshot.reviews) reviews.set(id, { id, submittedAt });
  return {
    ref, runId, headOid: snapshot.headOid, ciFailed: snapshot.ciFailed, since,
    reviews: [...reviews.values()].filter((review) => Date.parse(review.submittedAt) >= cutoff),
  };
}

function schedulePoll(due = Date.now() + POLL_MS) {
  if (entries.size === 0) return;
  lifecycle.schedule("poll", due, () => {
    void lifecycle.run("poll", poll, schedulePoll).catch(() => {
      console.warn("[pullRequests] Unable to check watched pull requests");
    });
  });
}

async function poll(current: () => boolean): Promise<null> {
  const leased = await leasePrSource("github");
  if (!current() || !leased) return null;

  const watches = [...entries];
  const sessionCutoff = sessionStartedAt;
  const leaseCurrent = () => current() && leased.current();
  const check = async ([key, entry]: [string, WatchEntry]) => {
    const ownsWatch = () => leaseCurrent() && entries.get(key) === entry;
    const retireIfUnavailable = async () => {
      if (!ownsWatch()) return true;
      const available = await canWatchRun(entry.runId);
      if (!ownsWatch()) return true;
      if (available) return false;
      changeWatch(key, null);
      publish({ ref: entry.ref });
      return true;
    };

    try {
      if (await retireIfUnavailable() || !ownsWatch()) return;
      const startedAt = Date.now();
      const cutoff = Math.max(Date.parse(entry.since), sessionCutoff);
      const reviewSince = new Date(cutoff).toISOString();
      const snapshot = await leased.source.getWatchSnapshot(
        entry.ref, reviewSince, AbortSignal.any([shutdown.signal, AbortSignal.timeout(20_000)]),
      );
      if (await retireIfUnavailable() || !ownsWatch()) return;

      const nextWindow = reviewWindow(startedAt);
      const since = reviewSince > nextWindow ? reviewSince : nextWindow;
      const seen = new Set(entry.reviews.map((review) => review.id));
      const newReviews = new Map(snapshot.reviews
        .filter((review) => {
          const submittedAt = Date.parse(review.submittedAt);
          return !seen.has(review.id) && submittedAt >= cutoff && submittedAt > sessionCutoff;
        })
        .map((review) => [review.id, review]));
      // The rollup has no transition timestamp. The first successful read
      // after startup sets the baseline for each restored watch.
      const ciFailed = !restoredWatches.has(entry) && snapshot.ciFailed &&
        (!entry.ciFailed || snapshot.headOid !== entry.headOid);
      const closed = snapshot.state !== "open";
      changeWatch(key, closed ? null : checkpoint(entry.ref, entry.runId, snapshot, since, entry));
      const body = `${entry.ref.owner}/${entry.ref.repo} #${entry.ref.number} · ${snapshot.title.slice(0, 160)}`;
      if (ciFailed) publish({ ref: entry.ref, notification: { runId: entry.runId, title: "Pull request CI failed", body } });
      if (newReviews.size) {
        const reviewer = newReviews.values().next().value?.author;
        const title = newReviews.size > 1 ? `${newReviews.size} new pull request reviews`
          : reviewer ? `New pull request review from ${reviewer}` : "New pull request review";
        publish({ ref: entry.ref, notification: { runId: entry.runId, title, body } });
      }
      if (closed && !ciFailed && !newReviews.size) publish({ ref: entry.ref });
    } catch {
      if (current()) console.warn(`[pullRequests] Unable to check ${key}`);
    }
  };
  for (let offset = 0; offset < watches.length && leaseCurrent(); offset += POLL_CONCURRENCY) {
    await Promise.all(watches.slice(offset, offset + POLL_CONCURRENCY).map(check));
  }
  return null;
}

export const pullRequestWatchService = {
  start() {
    if (!lifecycle.start()) return;
    sessionStartedAt = Date.now();
    shutdown = new AbortController();
    pendingWatches.clear();
    entries = new Map();
    storagePath = undefined;
    try {
      const file = path.join(getBackendRuntime().getPath("userData"), "pull-request-watches.json");
      entries = readWatches(file);
      for (const entry of entries.values()) restoredWatches.add(entry);
      storagePath = file;
    } catch {
      console.warn("[pullRequests] Unable to load pull request watches");
    }
    schedulePoll(Date.now());
  },

  stop() {
    shutdown.abort();
    return lifecycle.stop();
  },

  get(input: PrRefInput): PrWatch | null {
    const key = pullRequestKey(watchRef(input));
    if (!storagePath) throw new Error("Pull request watch storage is unavailable");
    const entry = entries.get(key);
    return entry ? { runId: entry.runId } : null;
  },

  async set(input: SetPrWatchInput): Promise<PrWatch | null> {
    const ref = watchRef(input);
    const key = pullRequestKey(ref);
    if (!storagePath || !lifecycle.running) throw new Error("Pull request watch storage is unavailable");
    if (input.watching === false) {
      pendingWatches.delete(key);
      if (entries.has(key)) {
        changeWatch(key, null);
        publish({ ref });
      }
      return null;
    }
    if (input.watching !== true || typeof input.runId !== "string" || !input.runId || input.runId.length > 256) {
      throw new Error("Open this pull request from a chat to watch it");
    }
    const existing = this.get(ref);
    if (existing) return existing;
    const pending = pendingWatches.get(key);
    if (pending) return pending;
    const { runId } = input;
    const job = lifecycle.run(`setup:${++nextSetupId}`, async (current) => {
      const stillPending = () => current() && pendingWatches.get(key) === job;
      if (!await canWatchRun(runId)) throw new Error("This chat is unavailable on this backend");
      if (!stillPending()) return null;
      const leased = await leasePrSource("github");
      if (!stillPending()) return null;
      if (!leased) throw new Error("Connect GitHub in Settings → Connections to watch pull requests");
      const since = reviewWindow(Date.now());
      const snapshot = await leased.source.getWatchSnapshot(
        ref, since, AbortSignal.any([shutdown.signal, AbortSignal.timeout(20_000)]),
      );
      if (!stillPending()) return null;
      if (snapshot.state !== "open") throw new Error("Only open pull requests can be watched");
      if (!await canWatchRun(runId)) throw new Error("This chat is no longer available on this backend");
      if (!stillPending()) return null;
      if (!leased.current()) throw new Error("The GitHub connection changed. Try watching again");
      const first = entries.size === 0;
      changeWatch(key, checkpoint(ref, runId, snapshot, since));
      if (first) schedulePoll();
      publish({ ref });
      return { runId };
    });
    pendingWatches.set(key, job);
    try {
      return await job;
    } finally {
      if (pendingWatches.get(key) === job) pendingWatches.delete(key);
    }
  },
};
