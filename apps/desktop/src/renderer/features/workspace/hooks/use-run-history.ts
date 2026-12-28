import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ReadRunHistoryPayload, RunHistoryCursor } from "@mains/contracts/runs";
import { EMPTY_HISTORY, beginHistoryWindow, completeHistoryWindow, failHistoryWindow, followHistoryWindow,
  historyWindowRequest, createHistoryRequests, type HistoryWindowState as HistoryState } from "@mains/contracts/transcript-history";
import type { RunTurn } from "@/lib/redux/api";
import { appApi } from "@/lib/transport";
import { getTransport, onTransportChange } from "@/lib/transport/registry";
import type { TransportStatus } from "@/lib/transport/types";
import type { RunEvent } from "../types";
import { historySyncBase, mapHistoryPage, type MappedHistoryPage } from "../lib/run-history-page";
import { createRunCache, pruneRunMap } from "../lib/run-cache";

export interface TranscriptHistory {
  hasOlder: boolean;
  hasNewer: boolean;
  loading: boolean;
  error: string | null;
  following: boolean;
  /** An explicitly paged window that ends before the live conversation. */
  historical: boolean;
  latestRevision?: number;
  loadOlder(): Promise<void>;
  loadNewer(): Promise<void>;
  loadLatest(): Promise<void>;
  loadAt?(cursor: RunHistoryCursor, signal: AbortSignal): Promise<void>;
  retry(): Promise<void>;
  setFollowing(following: boolean): void;
}

/** A bounded transcript window, independent of the provider's complete history. */
export function useRunHistory(cache: ReturnType<typeof createRunCache>, activeRunId: string | null) {
  const [runEvents, setRunEvents] = useState<Record<string, RunEvent[]>>({});
  const [runTurns, setRunTurns] = useState<Record<string, RunTurn[]>>({});
  const [states, setStates] = useState<Record<string, HistoryState>>({});
  const stateRef = useRef<Record<string, HistoryState>>({});
  const [requests] = useState(createHistoryRequests);
  const [pages] = useState(() => new Map<string, MappedHistoryPage>());
  const attached = useRef<typeof cache | null>(cache);
  const latestSequence = useRef(0);
  useLayoutEffect(() => {
    attached.current = cache;
    return () => { attached.current = null; requests.clear(); pages.clear(); };
  }, [cache, requests, pages]);

  const update = useCallback((runId: string, state: HistoryState) => {
    stateRef.current = { ...stateRef.current, [runId]: state };
    setStates(stateRef.current);
  }, []);

  const load = useCallback((runId: string, direction: ReadRunHistoryPayload["direction"] = "refresh",
    jump?: { cursor: RunHistoryCursor; signal: AbortSignal }) => {
    if (attached.current !== cache) return Promise.resolve();
    return requests.run(runId, cache, direction, async (signal) => {
      if (jump?.signal.aborted) return;
      const initial = cache.isLoaded(runId) ? stateRef.current[runId] ?? EMPTY_HISTORY : EMPTY_HISTORY;
      const request: ReadRunHistoryPayload = jump
        ? { runId, direction: "newer", cursor: jump.cursor, deferToolOutput: true }
        : historyWindowRequest(runId, initial, direction);
      update(runId, beginHistoryWindow(initial, request.direction));
      try {
        const read = async (base?: string) => {
          const response = await appApi.runs.getHistory({
            ...request, historySync: base ? { version: 1, base } : { version: 1 },
          });
          if (signal.aborted || jump?.signal.aborted) return;
          if (!response.success) throw new Error(response.error);
          const mapped = mapHistoryPage(response.data, runId, pages.get(runId), base);
          return mapped ? { page: response.data, mapped } : undefined;
        };
        let accepted = await read(historySyncBase(request, pages.get(runId)));
        if (!accepted && !signal.aborted && !jump?.signal.aborted) {
          const previous = pages.get(runId);
          if (previous) previous.token = undefined;
          accepted = await read();
        }
        if (signal.aborted) return;
        if (jump?.signal.aborted) { update(runId, initial); return; }
        if (!accepted) throw new Error("Invalid conversation history response");
        const { page, mapped } = accepted;
        if (jump && !page.artifacts.some(artifact => artifact.id === jump.cursor.id)) throw new Error("Message unavailable");
        const allowed = cache.touch(runId);
        // Only an already retained window can be evicted. Other conversations
        // may still be preparing their independent first page.
        for (const id of pages.keys()) {
          if (!allowed.has(id)) {
            requests.retire(id);
            pages.delete(id);
          }
        }
        cache.markLoaded(runId);
        pages.set(runId, mapped);
        setRunEvents((events) => pruneRunMap(events[runId] === mapped.events
          ? events : { ...events, [runId]: mapped.events }, allowed));
        setRunTurns((turns) => pruneRunMap(turns[runId] === mapped.turns
          ? turns : { ...turns, [runId]: mapped.turns }, allowed));
        const metadata = new Set(allowed);
        for (const [id, state] of Object.entries(stateRef.current)) {
          if (!state.loaded && state.loading) metadata.add(id);
        }
        stateRef.current = pruneRunMap(stateRef.current, metadata);
        update(runId, completeHistoryWindow(stateRef.current[runId] ?? initial, page, request.direction,
          request.direction === "latest" ? ++latestSequence.current : initial.latestRevision));
      } catch (error) {
        if (signal.aborted) return;
        if (jump) {
          update(runId, initial);
          if (!jump.signal.aborted) throw error;
          return;
        }
        const previous = pages.get(runId);
        if (previous) previous.token = undefined;
        update(runId, failHistoryWindow(stateRef.current[runId] ?? initial, request.direction, error));
      }
    });
  }, [cache, pages, requests, update]);

  const clear = useCallback(() => {
    requests.clear();
    pages.clear();
    cache.clear();
    stateRef.current = {};
    setStates({});
    setRunEvents({});
    setRunTurns({});
  }, [cache, pages, requests]);
  useLayoutEffect(() => {
    // A WebSocket can reconnect without replacing its transport. Keep the
    // visible transcript, but retire in-flight reads and connection tokens.
    const retireConnection = (status: TransportStatus) => {
      for (const page of pages.values()) page.token = undefined;
      // Reads queued while disconnected already requested a full page.
      if (status === "connected") return;
      requests.clear();
      for (const [id, state] of Object.entries(stateRef.current)) {
        if (state.loading) update(id, { ...state, loading: false });
      }
    };
    let unsubscribe = getTransport().onStatusChange(retireConnection);
    const offChange = onTransportChange((transport) => {
      unsubscribe();
      clear();
      unsubscribe = transport.onStatusChange(retireConnection);
    });
    return () => { offChange(); unsubscribe(); };
  }, [clear, pages, requests, update]);
  const forget = useCallback((runId: string) => {
    requests.retire(runId);
    pages.delete(runId);
    const next = { ...stateRef.current };
    delete next[runId];
    stateRef.current = next;
    setStates(next);
    setRunEvents((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== runId)));
    setRunTurns((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== runId)));
  }, [pages, requests]);

  const current = activeRunId ? states[activeRunId] : undefined;
  const history: TranscriptHistory = {
    hasOlder: current?.hasOlder ?? false,
    hasNewer: current?.hasNewer ?? false,
    following: current?.following ?? true,
    historical: current?.historical ?? false,
    latestRevision: current?.latestRevision ?? 0,
    loading: current?.loading ?? false,
    error: current?.error ?? null,
    loadOlder: () => activeRunId ? load(activeRunId, "older") : Promise.resolve(),
    loadNewer: () => activeRunId ? load(activeRunId, "newer") : Promise.resolve(),
    loadLatest: () => activeRunId ? load(activeRunId, "latest") : Promise.resolve(),
    loadAt: (cursor, signal) => activeRunId ? load(activeRunId, "newer", { cursor, signal }) : Promise.resolve(),
    retry: () => activeRunId ? load(activeRunId, stateRef.current[activeRunId]?.retryDirection ?? "refresh") : Promise.resolve(),
    setFollowing: (value) => {
      if (!activeRunId) return;
      const state = stateRef.current[activeRunId] ?? EMPTY_HISTORY;
      const next = followHistoryWindow(state, value);
      if (state !== next) update(activeRunId, next);
    },
  };
  return { runEvents, runTurns, load, clear, forget, history };
}
