import type { RunSession, RunSessionResult } from "./run-session";

const activeSessions = new Map<string, RunSession>();
const idleWaiters = new Map<string, Array<() => void>>();
// Title generation can outlive the turn, including after a Mate has reported.
const titles = new Map<AbortController, Promise<void>>();
let closing = false;

export const runSessionRegistry = {
  open(): void {
    closing = false;
  },

  async trackTitle(work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (closing) return;
    const controller = new AbortController();
    const task = work(controller.signal);
    titles.set(controller, task);
    try { await task; }
    finally { titles.delete(controller); }
  },

  register(runId: string, session: RunSession): void {
    activeSessions.set(runId, session);
  },

  unregister(runId: string, session?: RunSession): void {
    if (session && activeSessions.get(runId) !== session) return;
    activeSessions.delete(runId);
    for (const resolve of idleWaiters.get(runId) ?? []) resolve();
    idleWaiters.delete(runId);
  },

  /** A native voice turn may arrive while the previous turn is finalizing. */
  whenIdle(runId: string): Promise<void> {
    if (!activeSessions.has(runId)) return Promise.resolve();
    return new Promise((resolve) => {
      const waiters = idleWaiters.get(runId) ?? [];
      waiters.push(resolve);
      idleWaiters.set(runId, waiters);
    });
  },

  get(runId: string): RunSession | undefined {
    return activeSessions.get(runId);
  },

  active(): IterableIterator<RunSession> {
    return activeSessions.values();
  },

  /** Cancel unfinished generation, but finish accepted writes before SQLite closes. */
  async shutdownAll(reason: string = "App quit during run"): Promise<void> {
    closing = true;
    for (const controller of titles.keys()) controller.abort();
    const result: RunSessionResult = { status: "failed", summary: reason };
    await Promise.allSettled([
      ...titles.values(),
      ...Array.from(activeSessions.values(), (session) => session.finalize(result)),
    ]);
  },
};
