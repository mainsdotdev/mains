// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRunCache } from "../lib/run-cache";
import * as mappers from "../lib/run-event-mappers";
const { getHistory } = vi.hoisted(() => ({ getHistory: vi.fn() }));
vi.mock("@/lib/transport", () => ({ appApi: { runs: { getHistory } } }));
import { useRunHistory } from "./use-run-history";
import { getTransport, setTransport } from "@/lib/transport/registry";
import { IpcTransport } from "@/lib/transport/ipc-transport";

const cursor = (id: number) => ({ timestamp: id * 1000, source: "artifact" as const, id });
function page(first: number, count = 10, end: number | null = null) {
  return { success: true, data: {
    artifacts: Array.from({ length: count }, (_, offset) => ({
      id: first + offset, runId: "r", kind: "report", content: `message-${first + offset}`, createdAt: new Date((first + offset) * 1000),
    })), toolCalls: [], turns: [], start: cursor(first), end: end == null ? null : cursor(end),
    last: cursor(99), hasOlder: first > 0, hasNewer: end != null,
  } };
}
beforeEach(() => { getHistory.mockReset(); });

const token = (value: string) => ({ version: 1, token: value });
const sync = (value: string, base: string, artifacts: number[], toolCalls: number[] = [], turns: number[] = []) =>
  ({ ...token(value), base, order: { artifacts, toolCalls, turns } });
const response = (historySync: unknown, rows: object = {}) => ({
  success: true, data: { ...page(1, 0).data, historySync, ...rows },
});
const artifact = (id: number) => page(id, 1).data.artifacts[0];
const turn = (id: number) => ({ id, runId: "r", turnIndex: id, createdAt: new Date(id * 1000), status: "active" });
const call = (id: number) => ({ id, runId: "r", createdAt: new Date(id * 1000), toolName: "Read", status: "running" });
const sentSync = () => getHistory.mock.calls.at(-1)?.[0].historySync;

it("jumps directly to an old search match and ignores a retired jump", async () => {
  const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
  getHistory.mockResolvedValueOnce(page(90)).mockResolvedValueOnce(page(2, 6, 8));
  await act(() => view.result.current.load("r", "latest"));
  await act(() => view.result.current.history.loadAt!(cursor(3), new AbortController().signal));
  expect(getHistory).toHaveBeenLastCalledWith(expect.objectContaining({ direction: "newer", cursor: cursor(3) }));
  expect(view.result.current.runEvents.r.map(row => row.id)).toContain("artifact-3");
  expect(view.result.current.history).toMatchObject({ historical: true, following: false, hasNewer: true });

  const request = new AbortController();
  let respond!: (value: ReturnType<typeof page>) => void;
  getHistory.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  let jump!: Promise<void>;
  await act(async () => { jump = view.result.current.history.loadAt!(cursor(80), request.signal); });
  await act(async () => { request.abort(); respond(page(79, 6, 85)); await jump; });
  expect(view.result.current.runEvents.r.map(row => row.id)).toContain("artifact-3");
  expect(view.result.current.history.loading).toBe(false);
  view.unmount();
});

describe("transcript refresh deltas", () => {
  it("maps only changed rows, keeps source ids separate and adopts the full order and bounds", async () => {
    const mapArtifact = vi.spyOn(mappers, "mapArtifactToEvent");
    const mapTool = vi.spyOn(mappers, "mapToolCallToEvent");
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    try {
      getHistory.mockResolvedValueOnce(response(token("a"), {
        artifacts: [artifact(-2), artifact(1), artifact(2)], toolCalls: [call(1)], turns: [turn(1), turn(2)],
      })).mockResolvedValueOnce(response(sync("b", "a", [-2, 2, 3], [1], [2, 1]), {
        artifacts: [artifact(3)], toolCalls: [{ ...call(1), status: "done", output: "ok" }],
        turns: [{ ...turn(1), status: "completed", changes: { undoneAt: new Date(3000) } }],
        start: cursor(2), hasOlder: false,
      })).mockResolvedValueOnce(response(sync("c", "b", [-2, 2, 3], [1], [2, 1]), { hasOlder: true }));
      await act(() => view.result.current.load("r"));
      expect(sentSync()).toEqual({ version: 1 });
      const events = view.result.current.runEvents.r, turns = view.result.current.runTurns.r;
      await act(() => view.result.current.load("r"));
      expect(sentSync()).toEqual({ version: 1, base: "a" });
      const updated = view.result.current;
      expect(updated.runEvents.r.map((event) => event.id)).toEqual(["artifact--2", "tool-1", "artifact-2", "artifact-3"]);
      expect(updated.runEvents.r[0]).toBe(events[0]);
      expect(updated.runEvents.r[2]).toBe(events[3]);
      expect(updated.runEvents.r[1].metadata).toMatchObject({ status: "done", output: "ok" });
      expect(updated.runTurns.r[0]).toBe(turns[1]);
      expect(updated.runTurns.r[1]).toMatchObject({ id: 1, status: "completed", changes: { undoneAt: 3000 } });
      expect(updated.history.hasOlder).toBe(false);
      await act(() => view.result.current.load("r"));
      expect(getHistory.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: cursor(2), historySync: { version: 1, base: "b" } });
      expect(view.result.current.history.hasOlder).toBe(true);
      expect(view.result.current.runEvents).toBe(updated.runEvents);
      expect(view.result.current.runTurns).toBe(updated.runTurns);
      expect(mapArtifact).toHaveBeenCalledTimes(4);
      expect(mapTool).toHaveBeenCalledTimes(2);
    } finally {
      mapArtifact.mockRestore();
      mapTool.mockRestore();
      view.unmount();
    }
  });

  it("restores overlapping voice rows by source id and accepts timestamp-only corrections", async () => {
    const voice = (id: number) => ({ ...artifact(id), metadata: { voice: true, streamId: "same" } });
    getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [voice(1), voice(2), artifact(3)] }))
      .mockResolvedValueOnce(response(sync("b", "a", [1, 3]), { artifacts: [{ ...artifact(3), createdAt: new Date(500) }] }))
      .mockResolvedValueOnce(response(sync("c", "b", [])));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    expect(view.result.current.runEvents.r.map((event) => event.content)).toEqual(["message-2", "message-3"]);
    await act(() => view.result.current.load("r"));
    expect(view.result.current.runEvents.r.map((event) => event.content)).toEqual(["message-3", "message-1"]);
    expect(view.result.current.runEvents.r[0].timestamp.getTime()).toBe(500);
    await act(() => view.result.current.load("r"));
    expect(view.result.current.runEvents.r).toEqual([]);
    view.unmount();
  });

  it.each([
    ["wrong base", sync("b", "wrong", [1, 2]), [artifact(2)]],
    ["duplicate order id", sync("b", "a", [1, 1]), []],
    ["duplicate replacement", sync("b", "a", [2]), [artifact(2), artifact(2)]],
    ["omitted replacement", sync("b", "a", [1]), [artifact(2)]],
    ["unresolved id", sync("b", "a", [1, 2]), []],
    ["unresolved turn", sync("b", "a", [1], [], [3]), []],
    ["incomplete order", { ...token("b"), base: "a", order: { artifacts: [1], turns: [] } }, []],
    ["missing base", { ...token("b"), order: { artifacts: [1], turns: [], toolCalls: [] } }, []],
    ["foreign row", sync("b", "a", [1]), [{ ...artifact(1), runId: "other" }]],
  ])("recovers from a %s with one full read of the same bounds", async (_reason, invalid, artifacts) => {
    getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [artifact(1)] }))
      .mockResolvedValueOnce(response(invalid, { artifacts, start: cursor(20) }))
      .mockResolvedValueOnce(response(token("c"), { artifacts: [artifact(3)] }));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    await act(() => view.result.current.load("r"));
    expect(getHistory).toHaveBeenCalledTimes(3);
    expect(getHistory.mock.calls[2][0]).toEqual({ ...getHistory.mock.calls[1][0], historySync: { version: 1 } });
    expect(view.result.current.runEvents.r.map((event) => event.id)).toEqual(["artifact-3"]);
    view.unmount();
  });

  it("rejects a second invalid response without publishing partial rows or retrying indefinitely", async () => {
    getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [artifact(1)], turns: [turn(1)] }))
      .mockResolvedValue(response(sync("b", "a", [3], [], [4]), { artifacts: [artifact(3)], hasOlder: false }));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    const before = view.result.current;
    await act(() => view.result.current.load("r"));
    expect(getHistory).toHaveBeenCalledTimes(3);
    expect(view.result.current.runEvents).toBe(before.runEvents);
    expect(view.result.current.runTurns).toBe(before.runTurns);
    expect(view.result.current.history).toMatchObject({ error: expect.any(String), hasOlder: true });
    getHistory.mockResolvedValueOnce(page(4, 1));
    await act(() => view.result.current.history.retry());
    expect(sentSync()).toEqual({ version: 1 });
    expect(view.result.current.history.error).toBeNull();
    view.unmount();
  });

  it("accepts full responses to conditional requests, then drops the token on a legacy page", async () => {
    getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [artifact(1)] }))
      .mockResolvedValueOnce(response(token("b"), { artifacts: [artifact(2)] }))
      .mockResolvedValue(page(3, 1));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    await act(() => view.result.current.load("r"));
    expect(view.result.current.runEvents.r[0].content).toBe("message-2");
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1, base: "b" });
    const previous = view.result.current;
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1 });
    expect(view.result.current.runEvents).toBe(previous.runEvents);
    expect(view.result.current.runTurns).toBe(previous.runTurns);
    view.unmount();
  });

  it("merges an untagged page with repeated projection ids by display identity", async () => {
    const voice = { ...artifact(-1), metadata: { voice: true, streamId: "speech" } };
    getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [artifact(1)] }))
      .mockResolvedValue(response(undefined, {
        artifacts: [artifact(-1), voice, { ...artifact(-1), content: "updated" }],
      }));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    await act(() => view.result.current.load("r"));
    expect(getHistory).toHaveBeenCalledTimes(2);
    const events = view.result.current.runEvents.r;
    expect(events).toHaveLength(2);
    expect(events.find((event) => event.id === "artifact--1")?.content).toBe("updated");
    expect(events.find((event) => event.id === "stream-speech")).toBeDefined();
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1 });
    expect(view.result.current.runEvents.r).toBe(events);
    view.unmount();
  });

  it("preserves the confirmed window but drops its token on a failed refresh", async () => {
    getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [artifact(1)] }))
      .mockResolvedValueOnce({ success: false, error: "offline" })
      .mockResolvedValueOnce(response(token("b"), { artifacts: [artifact(2)] }));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    const previous = view.result.current.runEvents;
    await act(() => view.result.current.load("r"));
    expect(sentSync().base).toBe("a");
    expect(view.result.current.runEvents).toBe(previous);
    expect(view.result.current.history.error).toBe("offline");
    await act(() => view.result.current.history.retry());
    expect(getHistory.mock.calls.at(-1)?.[0]).toMatchObject({ direction: "refresh", cursor: cursor(1) });
    expect(sentSync()).toEqual({ version: 1 });
    expect(view.result.current.history.error).toBeNull();
    view.unmount();
  });

  it("uses a base for confirmed frozen bounds, never across navigation or a reading pause", async () => {
    getHistory.mockResolvedValueOnce(response(token("live")))
      .mockResolvedValueOnce(response(token("paused"), { end: cursor(100) }))
      .mockResolvedValueOnce(response(token("paused-2"), { end: cursor(100) }))
      .mockResolvedValueOnce(response(token("past"), { end: cursor(80), hasNewer: true }))
      .mockResolvedValueOnce(response(token("past-2"), { end: cursor(80), hasNewer: true }))
      .mockResolvedValueOnce(response(token("latest")));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    act(() => view.result.current.history.setFollowing(false));
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1 });
    await act(() => view.result.current.load("r"));
    expect(sentSync().base).toBe("paused");
    await act(() => view.result.current.history.loadOlder());
    expect(sentSync()).toEqual({ version: 1 });
    await act(() => view.result.current.load("r"));
    expect(sentSync().base).toBe("past");
    expect(view.result.current.history.historical).toBe(true);
    await act(() => view.result.current.history.loadLatest());
    expect(sentSync()).toEqual({ version: 1 });
    view.unmount();
  });

  it("retires conditional requests on disconnection and keeps the next full read queued for reconnect", async () => {
    const original = getTransport(), transport = new IpcTransport();
    let notify!: Parameters<typeof transport.onStatusChange>[0];
    vi.spyOn(transport, "onStatusChange").mockImplementation((listener) => { notify = listener; return () => {}; });
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    try {
      act(() => setTransport(transport));
      let previous!: (value: unknown) => void, current!: (value: unknown) => void;
      getHistory.mockResolvedValueOnce(response(token("a"), { artifacts: [artifact(1)] }))
        .mockReturnValueOnce(new Promise((resolve) => { previous = resolve; }))
        .mockReturnValueOnce(new Promise((resolve) => { current = resolve; }))
        .mockResolvedValueOnce(response(sync("c", "b", [2])));
      await act(() => view.result.current.load("r"));
      await act(async () => { void view.result.current.load("r"); });
      expect(sentSync().base).toBe("a");
      act(() => notify("reconnecting"));
      expect(view.result.current.history.loading).toBe(false);
      expect(view.result.current.runEvents.r[0].id).toBe("artifact-1");
      await act(async () => { void view.result.current.load("r"); });
      expect(sentSync()).toEqual({ version: 1 });
      act(() => notify("connected"));
      await act(async () => { current(response(token("b"), { artifacts: [artifact(2)] })); });
      await act(async () => { previous(response(sync("stale", "a", []))); });
      await act(() => view.result.current.load("r"));
      expect(sentSync().base).toBe("b");
      expect(view.result.current.runEvents.r[0].id).toBe("artifact-2");
      expect(getHistory).toHaveBeenCalledTimes(4);
    } finally {
      view.unmount();
      act(() => setTransport(original));
    }
  });

  it("discards an abandoned full retry after forget, and clears tokens on reset and eviction", async () => {
    let complete!: (value: unknown) => void;
    getHistory.mockResolvedValueOnce(response(token("first"), { artifacts: [artifact(1)] }))
      .mockResolvedValueOnce(response(sync("bad", "stale", [])))
      .mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }))
      .mockImplementation(async ({ runId }: { runId: string }) =>
        response(token(runId), { artifacts: [{ ...artifact(2), runId }] }));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    await act(async () => { void view.result.current.load("r"); });
    expect(getHistory).toHaveBeenCalledTimes(3);
    act(() => view.result.current.forget("r"));
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1 });
    await act(async () => { complete(response(token("late"), { artifacts: [artifact(3)] })); });
    expect(view.result.current.runEvents.r[0].id).toBe("artifact-2");
    await act(() => view.result.current.load("r"));
    expect(sentSync().base).toBe("r");
    for (const id of ["a", "b", "c", "d"]) {
      await act(() => view.result.current.load(id));
      expect(sentSync()).toEqual({ version: 1 });
    }
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1 });
    act(() => view.result.current.clear());
    await act(() => view.result.current.load("r"));
    expect(sentSync()).toEqual({ version: 1 });
    view.unmount();
  });
});

describe("bounded transcript cache", () => {
  it("retires an old backend response permanently through an A to B to A switch", async () => {
    const original = getTransport(), cache = createRunCache();
    let finish!: (value: ReturnType<typeof page>) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(page(80));
    const view = renderHook(() => useRunHistory(cache, "r"));
    let pending!: Promise<void>;
    await act(async () => { pending = view.result.current.load("r"); await Promise.resolve(); });
    act(() => { setTransport(new IpcTransport()); setTransport(original); });
    expect(view.result.current.history.loading).toBe(false);
    // The new generation must not wait for the old native read.
    await act(() => view.result.current.load("r"));
    await act(async () => { finish(page(90)); await pending; });
    expect(view.result.current.runEvents.r[0].content).toBe("message-80");
    view.unmount();
  });
  it("lets independent conversations finish their first loads concurrently", async () => {
    const pending = new Map<string, (result: ReturnType<typeof page>) => void>();
    getHistory.mockImplementation(({ runId }: { runId: string }) => new Promise((resolve) => pending.set(runId, resolve)));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    let first!: Promise<void>, second!: Promise<void>;
    await act(async () => { first = view.result.current.load("r"); second = view.result.current.load("other"); await Promise.resolve(); });
    act(() => view.result.current.history.setFollowing(false));
    await act(async () => { pending.get("other")!(page(80)); await second; });
    await act(async () => { pending.get("r")!(page(90)); await first; });
    expect(view.result.current.runEvents.other?.[0].content).toBe("message-80");
    expect(view.result.current.runEvents.r[0].content).toBe("message-90");
    expect(view.result.current.history.following).toBe(false);
    view.unmount();
  });
  it("retries failed older-page navigation from the last confirmed window", async () => {
    getHistory.mockResolvedValueOnce(page(90))
      .mockResolvedValueOnce({ success: false, error: "offline" })
      .mockResolvedValueOnce(page(70, 30, 100));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    await act(() => view.result.current.history.loadOlder());
    expect(view.result.current.runEvents.r[0].content).toBe("message-90");
    await act(() => view.result.current.history.retry());
    expect(getHistory.mock.calls.at(-1)?.[0]).toMatchObject({ direction: "older", cursor: cursor(90) });
    expect(view.result.current.history.historical).toBe(true);
    view.unmount();
  });
  it("refreshes an already loaded empty conversation without repeatedly treating it as a fresh latest page", async () => {
    getHistory.mockResolvedValue({ ...page(0, 0), data: { ...page(0, 0).data, start: null, last: null } });
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    const revision = view.result.current.history.latestRevision;
    await act(() => view.result.current.load("r"));
    expect(getHistory.mock.calls.at(-1)?.[0]).toMatchObject({ direction: "refresh", end: null });
    expect(view.result.current.history.latestRevision).toBe(revision);
    view.unmount();
  });

  it("forget releases an abandoned read and its late result cannot replace a reopened conversation", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(page(80));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    let pending!: Promise<void>;
    await act(async () => { pending = view.result.current.load("r"); await Promise.resolve(); });
    act(() => view.result.current.forget("r"));
    await act(() => view.result.current.load("r"));
    await act(async () => { finish(page(90)); await pending; });
    expect(view.result.current.runEvents.r[0].content).toBe("message-80");
    view.unmount();
  });

  it("evicting an in-flight retained window fences its response before a fresh reopen", async () => {
    getHistory.mockResolvedValue(page(90));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    let finish!: (value: ReturnType<typeof page>) => void, pending!: Promise<void>;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => { pending = view.result.current.load("r"); await Promise.resolve(); });
    for (const id of ["a", "b", "c", "d"]) await act(() => view.result.current.load(id));
    expect(view.result.current.runEvents.r).toBeUndefined();
    getHistory.mockResolvedValueOnce(page(80));
    await act(() => view.result.current.load("r"));
    await act(async () => { finish(page(90)); await pending; });
    expect(view.result.current.runEvents.r[0].content).toBe("message-80");
    view.unmount();
  });

  it("unmounting the history owner prevents a native completion from repopulating its cache", async () => {
    let finish!: (value: ReturnType<typeof page>) => void, pending!: Promise<void>;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const cache = createRunCache(), view = renderHook(() => useRunHistory(cache, "r"));
    await act(async () => { pending = view.result.current.load("r"); await Promise.resolve(); });
    view.unmount();
    finish(page(90)); await pending;
    expect(cache.isLoaded("r")).toBe(false);
  });

  it("invalidates a saved viewport when an evicted run opens a fresh latest page", async () => {
    getHistory.mockResolvedValue(page(90));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    const first = view.result.current.history.latestRevision;
    for (const id of ["a", "b", "c", "d"]) await act(() => view.result.current.load(id));
    expect(view.result.current.runEvents.r).toBeUndefined();
    await act(() => view.result.current.load("r"));
    expect(view.result.current.history.latestRevision).not.toBe(first);
  });
  it("opens the latest page and replaces the window instead of accumulating older pages", async () => {
    getHistory.mockResolvedValueOnce(page(90)).mockResolvedValueOnce(page(80, 20)).mockResolvedValueOnce(page(70, 30)).mockResolvedValueOnce(page(60, 30, 90));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    expect(getHistory.mock.calls[0][0]).toEqual({ runId: "r", direction: "latest", deferToolOutput: true, historySync: { version: 1 } });
    for (let i = 0; i < 3; i++) await act(() => view.result.current.history.loadOlder());
    expect(view.result.current.runEvents.r).toHaveLength(30);
    expect(view.result.current.runEvents.r[0].content).toBe("message-60");
    expect(view.result.current.runEvents.r.at(-1)?.content).toBe("message-89");
    expect(view.result.current.history.historical).toBe(true);
  });

  it("refreshes the frozen reading window and can return directly to the latest page", async () => {
    getHistory.mockResolvedValue(page(90));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    act(() => view.result.current.history.setFollowing(false));
    expect(view.result.current.history.following).toBe(false);
    await act(() => view.result.current.load("r"));
    expect(getHistory.mock.calls[1][0]).toMatchObject({ direction: "refresh", cursor: cursor(90), end: { timestamp: 99000, source: "artifact", id: 100 } });
    act(() => view.result.current.history.setFollowing(true));
    await act(() => view.result.current.history.loadLatest());
    expect(getHistory.mock.calls.at(-1)?.[0]).toEqual({ runId: "r", direction: "latest", deferToolOutput: true, historySync: { version: 1 } });
    expect(view.result.current.history.historical).toBe(false);
    expect(view.result.current.history.following).toBe(true);
  });

  it("keeps a paused latest window live when a frozen refresh reports newer rows", async () => {
    getHistory.mockResolvedValueOnce(page(90)).mockResolvedValueOnce(page(90, 10, 100));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    act(() => view.result.current.history.setFollowing(false));
    expect(view.result.current.history.historical).toBe(false);
    await act(() => view.result.current.load("r"));
    expect(view.result.current.history.hasNewer).toBe(true);
    expect(view.result.current.history.historical).toBe(false);
    expect(view.result.current.history.following).toBe(false);
    view.unmount();
  });

  it("preserves a reading pause made during an in-flight refresh", async () => {
    getHistory.mockResolvedValueOnce(page(90));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    const latestRevision = view.result.current.history.latestRevision;
    let finish!: (value: ReturnType<typeof page>) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    let refreshing!: Promise<void>;
    await act(async () => { refreshing = view.result.current.load("r"); await Promise.resolve(); });
    act(() => view.result.current.history.setFollowing(false));
    await act(async () => { finish(page(90)); await refreshing; });
    expect(view.result.current.history).toMatchObject({ following: false, historical: false, latestRevision });
    view.unmount();
  });

  it("serializes paging behind an in-flight refresh", async () => {
    getHistory.mockResolvedValueOnce(page(90));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    await act(() => view.result.current.load("r"));
    let finish!: (value: ReturnType<typeof page>) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(page(80, 20));
    let refreshing!: Promise<void>, paging!: Promise<void>;
    await act(async () => {
      refreshing = view.result.current.load("r");
      paging = view.result.current.history.loadOlder();
      await Promise.resolve();
    });
    expect(getHistory).toHaveBeenCalledTimes(2);
    await act(async () => { finish(page(90)); await refreshing; await paging; });
    expect(getHistory.mock.calls[2][0]).toMatchObject({ direction: "older", cursor: cursor(90) });
    expect(view.result.current.runEvents.r[0].content).toBe("message-80");
  });

  it("ignores responses after the view is cleared and retains errors for retry", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    getHistory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const cache = createRunCache();
    const view = renderHook(() => useRunHistory(cache, "r"));
    let loading!: Promise<void>;
    await act(async () => { loading = view.result.current.load("r"); await Promise.resolve(); });
    act(() => view.result.current.clear());
    await act(async () => { finish(page(90)); await loading; });
    expect(view.result.current.runEvents).toEqual({});
    getHistory.mockResolvedValueOnce({ success: false, error: "offline" }).mockResolvedValueOnce(page(90));
    await act(() => view.result.current.load("r"));
    expect(view.result.current.history.error).toBe("offline");
    await act(() => view.result.current.history.loadLatest());
    expect(view.result.current.history.error).toBeNull();
    expect(view.result.current.runEvents.r).toHaveLength(10);
  });
});
