/**
 * The workspace's run list and everything read off it: which run is selected,
 * each run's transcript, and how both get loaded.
 *
 * Two subjects are delegated rather than inlined here, because neither is about
 * *holding* run state:
 *  - `use-run-operations.ts` — starting, continuing, forking, reviewing;
 *  - `use-run-sync.ts` — the push subscriptions, the polling fallback, and
 *    finalization for a live run.
 *
 * Both reach back through the same three seams (`registerNewRun`,
 * `loadRunDetails`, `onRunUpdated`), which is the whole contract between them
 * and this hook. Bookkeeping that isn't React state at all — the retained-run
 * LRU, loaded flags, finalization — lives in `lib/run-cache.ts`. History request
 * ordering and refresh coalescing belong to the shared transcript owner.
 */

import { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { appApi, appEvents } from "@/lib/transport";
import type { Run } from "../types";
import type { ModeId } from "../../../../shared/modes";
import { toast } from "@/components/ui";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { runsApi, useArchiveRunMutation } from "@/lib/redux/api";
import { clearPendingRunId, detachAssistantRun, setActiveTab } from "@/lib/redux/slices/workspaceSlice";
import { onRunUiStateForgotten } from "@/lib/redux/ui-state-cleanup";
import { createRunCache } from "../lib/run-cache";
import { mergeTranscriptStreams } from "../lib/merge-transcript-streams";
import { omitCompletedCodexPreviews } from "../lib/run-event-mappers";
import { useRunOperations } from "./use-run-operations";
import { useRunSync } from "./use-run-sync";
import { useStreamingEvents } from "./use-streaming-events";
import { useRunHistory } from "./use-run-history";

const NO_WORKSPACE_IDS: readonly string[] = [];

export function useWorkspaceRuns(
  workspaceId: string | undefined,
  providerId?: string,
  mode?: ModeId,
  routeRunId?: string,
  /** Workspaces the user can switch to next; their run lists are fetched ahead. */
  prefetchWorkspaceIds: readonly string[] = NO_WORKSPACE_IDS,
  /** Embedded app conversations own their selection without changing workspace tabs. */
  options: { selection?: "workspace" | "local"; retainedRunIds?: readonly string[]; operationIsCurrent?: (accountId?: string) => boolean; atlasImage?: true; sideChatParentId?: string; routedWorkspaceId?: string } = {},
) {
  const publishSelection = options.selection !== "local";
  const { operationIsCurrent, routedWorkspaceId, sideChatParentId } = options;
  const [runs, setRuns] = useState<Run[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [cache] = useState(createRunCache);
  const { runEvents, runTurns, load: loadHistory, clear: clearHistory, forget: forgetHistory, history } = useRunHistory(cache, activeRunId);
  const persistedStreamIds = useMemo(() => new Set(
    (activeRunId ? runEvents[activeRunId] ?? [] : [])
      .map((event) => event.metadata?.streamId).filter((id): id is string => typeof id === "string"),
  ), [activeRunId, runEvents]);
  const { streamingEvents, clearTurnStreams } = useStreamingEvents(activeRunId, persistedStreamIds);
  const dispatch = useAppDispatch();
  const activeBackendId = useAppSelector((s) => s.backends.activeBackendId ?? "local");
  const [archiveRun] = useArchiveRunMutation();

  const eventsEndRef = useRef<HTMLDivElement>(null);
  // Which run a jump asked for, held in a ref: the mount effect depends on
  // `loadWorkspaceRuns`, so reading this from state would re-clear the page
  // every time the request is set or consumed.
  const pendingRunId = useAppSelector((s) => publishSelection ? s.workspace.pendingRunId : null);
  const pendingRunIdRef = useRef(pendingRunId);
  useEffect(() => {
    pendingRunIdRef.current = pendingRunId;
  }, [pendingRunId]);
  // Each workspace's last known run list, so switching back to one shows its
  // tabs in the same frame instead of an empty page while the list reloads.
  // Keep deleted IDs for this backend so reads that started before a delete
  // cannot put those chats back into the view.
  const { backendId, runLists, deletedRunIds } = useMemo(() => ({
    backendId: activeBackendId,
    runLists: new Map<string, Run[]>(),
    deletedRunIds: new Set<string>(),
  }), [activeBackendId]);

  useLayoutEffect(() => onRunUiStateForgotten((ownerBackendId, runId) => {
    if (ownerBackendId !== backendId || deletedRunIds.has(runId)) return;
    deletedRunIds.add(runId);
    for (const [id, list] of runLists) {
      if (list.some((run) => run.id === runId)) runLists.set(id, list.filter((run) => run.id !== runId));
    }
    setRuns((previous) => previous.some((run) => run.id === runId)
      ? previous.filter((run) => run.id !== runId)
      : previous);
    setActiveRunId((previous) => previous === runId ? null : previous);
    cache.forget(runId);
    forgetHistory(runId);
  }), [backendId, runLists, deletedRunIds, cache, forgetHistory]);

  // Which list the page is showing: a routed run, a workspace, or nothing.
  // `loadedKey` names the view whose list is known, so an empty `runs` can be
  // told apart from one that simply hasn't arrived yet.
  const viewKey = routeRunId
    ? `run:${routeRunId}`
    : workspaceId
      ? `ws:${workspaceId}`
      : null;
  const [shownView, setShownView] = useState({ key: viewKey, backendId });
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  if (shownView.key !== viewKey || shownView.backendId !== backendId) {
    // Swap during render, not in an effect: an effect would first paint the
    // workspace being left under the new one's name.
    const remembered =
      workspaceId && !routeRunId ? runLists.get(workspaceId) : undefined;
    setShownView({ key: viewKey, backendId });
    setRuns(remembered ?? []);
    setActiveRunId(remembered?.[0]?.id ?? null);
    setLoadedKey(remembered ? viewKey : null);
  }
  const runsLoaded = viewKey === null || loadedKey === viewKey;
  const missingRetainedIds = JSON.stringify(
    runsLoaded && workspaceId && !routeRunId
      ? (options.retainedRunIds ?? NO_WORKSPACE_IDS).filter((id) => !deletedRunIds.has(id) && !runs.some((run) => run.id === id))
      : [],
  );

  // An explicitly opened chat may be older than the recent workspace list.
  // Restore just its metadata; transcripts still load only when selected.
  useEffect(() => {
    const ids: string[] = JSON.parse(missingRetainedIds);
    if (!ids.length) return;
    let current = true;
    void (async () => {
      for (let start = 0; start < ids.length && current; start += 8) {
        const results = await Promise.allSettled(ids.slice(start, start + 8).map((id) => appApi.runs.getById(id)));
        if (!current) return;
        const restored = results.flatMap((result) => {
          if (result.status !== "fulfilled" || !result.value.success || !result.value.data) return [];
          const run = result.value.data;
          if (deletedRunIds.has(run.id)) return [];
          if (run.assistantId) { dispatch(detachAssistantRun({ backendId, runId: run.id })); return []; }
          return !run.sideChatParentId && !run.isReplica && !run.isArchived && run.workspaceId === workspaceId &&
            (!providerId || run.providerId === providerId) && (!mode || run.mode === mode) ? [run] : [];
        });
        setRuns((previous) => [...previous, ...restored.filter((run) => !previous.some((item) => item.id === run.id))]);
      }
    })();
    return () => { current = false; };
  }, [missingRetainedIds, workspaceId, providerId, mode, backendId, deletedRunIds, dispatch]);

  // A run selected through the floating window may need to join this list.
  // Its asynchronous fetch must not insert into a view navigated to later.
  const selectionRevisionRef = useRef(0);
  useLayoutEffect(() => () => {
    selectionRevisionRef.current += 1;
  }, [viewKey, providerId, mode, backendId]);

  // --- Internal helpers ---

  const clearState = useCallback(() => {
    setRuns([]);
    setActiveRunId(null);
    clearHistory();
    cache.clear();
  }, [cache, clearHistory]);

  /** Swap in a newer copy of one run, leaving the rest of the list untouched. */
  const onRunUpdated = useCallback((run: Run) => {
    setRuns((prev) => prev.map((r) => (r.id === run.id ? run : r)));
  }, []);

  // --- Data loading ---

  // Refresh coalescing and navigation now share the history owner's queue.
  const loadRunDetails = useCallback((runId: string, direction?: Parameters<typeof loadHistory>[1]) => (
    deletedRunIds.has(runId) ? Promise.resolve() : loadHistory(runId, direction)
  ), [deletedRunIds, loadHistory]);

  /** Select a newly created run and catch up even if its first push already fired. */
  const registerNewRun = useCallback(async (runId: string): Promise<string | null> => {
    if (operationIsCurrent && !operationIsCurrent()) return null;
    const runResult = await appApi.runs.getById(runId);
    if (operationIsCurrent && !operationIsCurrent(runResult.success ? runResult.data?.accountId : undefined)) return null;
    if (runResult.success && runResult.data && !runResult.data.assistantId && runResult.data.sideChatParentId === sideChatParentId && !deletedRunIds.has(runId)) {
      const newId = runResult.data.id;
      setRuns((prev) => [runResult.data, ...prev.filter((run) => run.id !== newId)]);
      setActiveRunId(newId);
      // Embedded conversations can start while the chat sidebar is unmounted.
      // Refresh its retained list without depending on a title/status push.
      dispatch(runsApi.util.invalidateTags(["Runs", "Workspaces"]));
      cache.touch(newId);
      void loadRunDetails(newId);
      return newId;
    }
    return null;
  }, [dispatch, cache, loadRunDetails, operationIsCurrent, deletedRunIds, sideChatParentId]);

  const loadWorkspaceRuns = useCallback(
    async (wsId: string, isCurrent: () => boolean) => {
      // A remembered list already put a run on screen; the reload refreshes
      // the list around it rather than jumping to another one.
      const wasShown = runLists.has(wsId);
      const rememberedRunId = runLists.get(wsId)?.[0]?.id;
      let filteredRuns: Run[] = [];
      try {
        const result = await appApi.runs.getByWorkspace(wsId, {
          limit: 50,
          providerId,
          mode,
          includePinned: mode === "developer",
        });
        if (result.success && result.data) {
          filteredRuns = result.data.filter((run: Run) => !run.assistantId && !run.sideChatParentId && !run.isReplica && !deletedRunIds.has(run.id));
        }
      } catch (err) {
        console.error("Failed to load workspace runs:", err);
      }
      // The user moved on while this was in flight.
      if (!isCurrent()) return;

      runLists.set(wsId, filteredRuns);
      setRuns(filteredRuns);
      setLoadedKey(`ws:${wsId}`);
      // A jump from outside the page (the background-runs dock, the chat
      // sidebar) names the run to open; every other arrival lands on the
      // newest one. Read through a ref so the request can't re-trigger
      // the mount effect.
      const pendingId = pendingRunIdRef.current;
      const requestedId = pendingId && !deletedRunIds.has(pendingId) ? pendingId : null;
      const requested = filteredRuns.find((run: Run) => run.id === requestedId);
      if (requested) dispatch(clearPendingRunId());
      const target = requested ?? (wasShown || requestedId ? undefined : filteredRuns[0]);
      if (target) {
        setActiveRunId(target.id);
        loadRunDetails(target.id);
        // A requested run must own the view too — without this, the
        // editor-tab auto-select (developer) or the new-chat neutral
        // state (tab-less modes) claims it instead.
        if (target === requested) {
          dispatch(setActiveTab(target.id));
        }
      } else if (
        rememberedRunId &&
        filteredRuns.some((run) => run.id === rememberedRunId)
      ) {
        // Prefetch only caches the tab list. The render-time workspace swap
        // selects its first run, so load that transcript even when no new tab
        // selection is needed.
        loadRunDetails(rememberedRunId);
      }
    },
    [runLists, loadRunDetails, providerId, mode, dispatch, deletedRunIds],
  );

  const loadRoutedRun = useCallback(
    async (runId: string, isCurrent: () => boolean) => {
      try {
        const [result, accountResult] = await Promise.all([
          appApi.runs.getById(runId),
          appApi.account.get(),
        ]);
        if (!isCurrent()) return;
        setLoadedKey(`run:${runId}`);
        const run = result.success ? result.data : null;
        const accountId =
          accountResult.success && accountResult.data
            ? accountResult.data.id
            : null;
        if (
          !run ||
          deletedRunIds.has(run.id) ||
          !accountId ||
          run.accountId !== accountId ||
          run.assistantId ||
          run.sideChatParentId !== sideChatParentId ||
          run.isArchived ||
          (routedWorkspaceId !== undefined && (run.isReplica || run.workspaceId !== routedWorkspaceId)) ||
          (providerId && run.providerId !== providerId) ||
          (mode && run.mode !== mode)
        ) {
          setRuns([]);
          setActiveRunId(null);
          if (pendingRunIdRef.current === runId) dispatch(clearPendingRunId());
          return;
        }
        setRuns([run]);
        setActiveRunId(run.id);
        if (pendingRunIdRef.current === run.id) dispatch(clearPendingRunId());
        if (publishSelection) dispatch(setActiveTab(run.id));
        await loadRunDetails(run.id);
        return run;
      } catch (err) {
        console.error("Failed to load routed run:", err);
        if (isCurrent()) setLoadedKey(`run:${runId}`);
      }
    },
    [providerId, mode, dispatch, loadRunDetails, publishSelection, deletedRunIds, routedWorkspaceId, sideChatParentId],
  );

  // The render-time swap above already put the remembered list on screen;
  // this reloads it. Transcripts are keyed by run, so a workspace switch keeps
  // them — switching back finds the last run's messages still in the LRU.
  useEffect(() => {
    let current = true;
    const isCurrent = () => current;
    let routedAccountId: string | undefined;
    const loading = (async () => {
      if (routeRunId) {
        clearState();
        const run = await loadRoutedRun(routeRunId, isCurrent);
        routedAccountId = run?.accountId;
      } else if (workspaceId) {
        await loadWorkspaceRuns(workspaceId, isCurrent);
      }
    })();
    // Other clients create chats and edit their preferences. Refresh the
    // relevant tabs without selecting them, including directly routed chats.
    // Wait for the initial read so it cannot overwrite a newer notification.
    const revisions = new Map<string, number>();
    const offUpdated = workspaceId || routeRunId ? appEvents.runs.onUpdated(({ runId }) => {
      if (deletedRunIds.has(runId) || (routeRunId && runId !== routeRunId)) return;
      const revision = (revisions.get(runId) ?? 0) + 1;
      revisions.set(runId, revision);
      void (async () => {
        await loading;
        if (!current || revisions.get(runId) !== revision || deletedRunIds.has(runId)) return;
        const result = await appApi.runs.getById(runId);
        if (!current || revisions.get(runId) !== revision || deletedRunIds.has(runId) || !result.success || !result.data) return;
        const run = result.data;
        if (run.assistantId || run.isReplica || run.isArchived || run.sideChatParentId !== sideChatParentId ||
            (routeRunId ? run.accountId !== routedAccountId || (routedWorkspaceId !== undefined && run.workspaceId !== routedWorkspaceId) : run.workspaceId !== workspaceId) ||
            (providerId && run.providerId !== providerId) || (mode && run.mode !== mode)) return;
        setRuns((previous) => previous.some((item) => item.id === run.id)
          ? previous.map((item) => item.id === run.id ? run : item)
          : [run, ...previous]);
      })().catch((error) => console.error("Failed to refresh an updated workspace chat:", error));
    }) : undefined;
    return () => {
      current = false;
      offUpdated?.();
    };
  }, [workspaceId, routeRunId, providerId, mode, loadRoutedRun, loadWorkspaceRuns, clearState, deletedRunIds, routedWorkspaceId, sideChatParentId]);

  // Keep the remembered list current as runs are started, renamed, or closed.
  useEffect(() => {
    if (workspaceId && !routeRunId && loadedKey === `ws:${workspaceId}`) {
      runLists.set(workspaceId, runs);
    }
  }, [runs, workspaceId, routeRunId, loadedKey, runLists]);

  // Remember the other workspaces' lists up front, so even the first switch to
  // one lands on its tabs rather than an empty strip.
  useEffect(() => {
    for (const id of prefetchWorkspaceIds) {
      if (id === workspaceId || runLists.has(id)) continue;
      void appApi.runs
        .getByWorkspace(id, { limit: 50, providerId, mode, includePinned: mode === "developer" })
        .then((result) => {
          if (result.success && result.data && !runLists.has(id)) {
            runLists.set(id, result.data.filter((run: Run) => !run.assistantId && !run.sideChatParentId && !run.isReplica && !deletedRunIds.has(run.id)));
          }
        })
        .catch(() => {});
    }
  }, [prefetchWorkspaceIds, workspaceId, runLists, providerId, mode, deletedRunIds]);

  // Same-workspace jumps (a chat sidebar click with no navigation): the mount
  // path above never re-runs, so consume the request here once its run is in
  // the loaded list. Cross-workspace jumps are consumed by the mount path,
  // which clears the request before this effect can see it.
  useEffect(() => {
    if (!pendingRunId || deletedRunIds.has(pendingRunId)) return;
    const target = runs.find((run) => run.id === pendingRunId);
    if (!target) return;
    dispatch(clearPendingRunId());
    dispatch(setActiveTab(target.id));
    // Update local state after the effect consumes the navigation request.
    queueMicrotask(() => {
      if (deletedRunIds.has(target.id)) return;
      setActiveRunId(target.id);
      loadRunDetails(target.id);
    });
  }, [pendingRunId, runs, dispatch, loadRunDetails, deletedRunIds]);

  // --- Delegated subjects ---

  const { finalizeRun, beginRunRead } = useRunSync({
    runs,
    scopeKey: JSON.stringify([viewKey, providerId, mode]),
    activeRunId,
    cache,
    loadRunDetails,
    onRunUpdated,
    clearTurnStreams,
  });

  const {
    isLoading,
    error,
    createVoiceConversation,
    executeRun,
    continueRun: continueRunOperation,
    forkRun,
    executeReview,
    checkCanResume,
  } = useRunOperations({ registerNewRun, loadRunDetails, onRunUpdated, operationIsCurrent, atlasImage: options.atlasImage, sideChatParentId });

  const continueRun = useCallback(async (...args: Parameters<typeof continueRunOperation>) => {
    const succeeded = await continueRunOperation(...args);
    if (succeeded) await loadRunDetails(args[0], "latest");
    return succeeded;
  }, [continueRunOperation, loadRunDetails]);

  // --- Derived transcript ---

  const combinedEvents = useMemo(() => {
    const dbEvents = activeRunId
      ? omitCompletedCodexPreviews(runEvents[activeRunId] || [], activeRunId) : [];
    return mergeTranscriptStreams(dbEvents, streamingEvents, history.historical);
  }, [activeRunId, runEvents, streamingEvents, history.historical]);
  const currentEvents = combinedEvents;

  // --- Tab operations ---

  const closeTab = useCallback(
    async (runId: string) => {
      const revision = selectionRevisionRef.current;
      try {
        await archiveRun(runId).unwrap();
      } catch (error) {
        console.error("[useWorkspaceRuns] Failed to archive run:", error);
        toast.error(
          error instanceof Error ? error.message : "Failed to archive run",
        );
        return false;
      }

      if (revision === selectionRevisionRef.current) setRuns((prev) => {
        const newRuns = prev.filter((r) => r.id !== runId);
        if (activeRunId === runId && newRuns.length > 0) {
          setActiveRunId(newRuns[0].id);
          loadRunDetails(newRuns[0].id);
        } else if (newRuns.length === 0) {
          setActiveRunId(null);
        }
        return newRuns;
      });
      // Drop from the LRU + incremental bookkeeping so reopening re-fetches fresh.
      cache.forget(runId);
      forgetHistory(runId);
      return true;
    },
    [activeRunId, archiveRun, loadRunDetails, cache, forgetHistory],
  );

  const selectTab = useCallback(
    (runId: string) => {
      if (deletedRunIds.has(runId)) return;
      const revision = selectionRevisionRef.current;
      const known = runs.find(run => run.id === runId);
      if (known?.assistantId || known?.isReplica) return;
      const wasPending = runs.some(
        (run) =>
          run.id === runId &&
          (run.status === "running" || run.status === "queued"),
      );

      // Unknown IDs need ownership metadata before their transcript can enter the workspace surface.
      if (known) { setActiveRunId(runId); void loadRunDetails(runId); }
      const request = beginRunRead(runId);
      if (!request) return;
      void (async () => {
        try {
          const result = await appApi.runs.getById(runId);
          if (!request.current() || revision !== selectionRevisionRef.current || deletedRunIds.has(runId) || !result.success || !result.data) return;
          const run = result.data;
          if (run.assistantId) { dispatch(detachAssistantRun({ backendId, runId: run.id })); return; }
          if (run.isReplica || run.isArchived || run.sideChatParentId !== sideChatParentId ||
            (providerId && run.providerId !== providerId) ||
            (mode && run.mode !== mode) ||
            (workspaceId && run.workspaceId !== workspaceId)) return;
          if (!known) { setActiveRunId(run.id); void loadRunDetails(run.id); }

          // The other renderer can create a run after this window loaded its
          // workspace. Selecting it must also make its tab available locally.
          setRuns((previous) => previous.some((item) => item.id === run.id)
            ? previous.map((item) => item.id === run.id ? run : item)
            : [run, ...previous]);
          if (wasPending) await finalizeRun(run, request.current);
        } catch { /* Failed metadata refresh preserves the selected context for retry. */ }
        finally { request.release(); }
      })();
    },
    [runs, loadRunDetails, finalizeRun, workspaceId, providerId, mode, beginRunRead, backendId, dispatch, deletedRunIds, sideChatParentId],
  );

  const activeRun = runs.find((r) => r.id === activeRunId);
  // The active run's transcript hasn't arrived yet (first open, or evicted from
  // the LRU) — distinct from a run that genuinely has no events.
  const isTranscriptLoading = activeRunId !== null && !(activeRunId in runEvents);
  const currentTurns = useMemo(
    () => (activeRunId ? runTurns[activeRunId] || [] : []),
    [activeRunId, runTurns],
  );

  return {
    runs,
    runsLoaded,
    setRuns,
    activeRunId,
    activeRun,
    runEvents,
    currentEvents,
    isTranscriptLoading,
    currentTurns,
    runTurns,
    isRunDetailsLoaded: cache.isLoaded,
    loadRunDetails,
    isLoading,
    error,
    eventsEndRef,
    history,
    setActiveRunId,
    createVoiceConversation,
    executeRun,
    continueRun,
    forkRun,
    executeReview,
    checkCanResume,
    closeTab,
    selectTab,
  };
}
