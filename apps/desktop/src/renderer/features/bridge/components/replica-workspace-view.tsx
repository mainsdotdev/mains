import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useNavigate, useParams } from "react-router-dom";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import type { ModeId } from "@mains/contracts/modes";
import { ActionDropdown, Button, Text } from "@/components/ui";
import { ArrowUp, Chat } from "@/components/ui/icons";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  useGetRunByIdQuery,
  useGetRunsByWorkspaceQuery,
  type Run,
  type RunTurn,
  type Workspace,
} from "@/lib/redux/api";
import {
  setActiveTab,
  clearPendingRunId,
  activateWorkspaceView,
  setComposerContextKey,
} from "@/lib/redux/slices/workspaceSlice";
import { setRightPaneContextKey } from "@/lib/redux/slices/appSettingsSlice";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { ReplicaViewContext } from "@/hooks/use-replica-view";
import { WorkspaceEvents } from "@/features/workspace/components/workspace-events";
import { ProjectChatHeader } from "@/features/workspace/components/project-chat-header";
import {
  TodoSummaryBar,
  parseStructuralPlanSnapshot,
} from "@/features/workspace/components/todo-summary-bar";
import { createRunCache } from "@/features/workspace/lib/run-cache";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { chatLabel } from "@/components/layout/sidebar/chat-item";
import { useSideChats } from "@/features/workspace/hooks/use-side-chats";
import { useRunHistory } from "@/features/workspace/hooks/use-run-history";
import { useRunEventRefetch } from "@/features/workspace/hooks/use-run-event-refetch";
import { CONTENT_COLUMN_GUTTER } from "@/features/workspace/lib/content-column";
import { workspaceViewKey } from "@/features/workspace/lib/ui-context";
import {
  getProviderVariant,
  getProviderVariantById,
  type ProviderVariant,
} from "@/lib/provider-variants";
import { useBridgeRun } from "../hooks/use-bridge";
import { bridgeBackend } from "../lib/backends";
import { ReplicaComposerBar, isReplicaLive } from "./replica-composer-bar";
const EMPTY_RUNS: Run[] = [];
const EMPTY_TURNS: RunTurn[] = [];

const runVariant = (run: Pick<Run, "providerId">, fallback: ProviderVariant) =>
  getProviderVariantById(run.providerId)?.variant ?? fallback;

/** Replica workspaces have no interactive split panes. Open the child’s own
 * Bridge stream in the transcript while keeping its parent as the workspace tab. */
function ReplicaChatNavigation({ run }: { run: Run }) {
  const navigate = useNavigate();
  const sideChats = useSideChats(run);
  const trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const open = (id: string) => navigate(`${WORKSPACE_BASE_PATH}/runs/${id}`);
  const parentId = run.sideChatParentId;
  if (parentId) return (
    <Button variant="icon" iconSize="sm" tooltip="Back to main chat" aria-label="Back to main chat"
      onClick={() => open(parentId)}>
      <ArrowUp aria-hidden="true" className="size-3.5 -rotate-90" />
    </Button>
  );
  if (!sideChats.length) return null;
  const label = `Side chats (${sideChats.length})`;
  return <>
    <Button variant="icon" iconSize="sm" ref={trigger} tooltip={label} tooltipPosition="bottom"
      aria-label={label} aria-haspopup="menu" aria-expanded={!!position}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setPosition(position ? null : { x: rect.left, y: rect.bottom + 4 });
      }}>
      <ArrowUp aria-hidden="true" className="size-3.5 rotate-180" />
    </Button>
    {position && <ActionDropdown label="Side chats" position={position} triggerRef={trigger}
      minWidth={220} onClose={() => setPosition(null)}
      items={sideChats.map(child => ({
        label: chatLabel(child), icon: <Chat className="size-3.5" />, symbol: "bubble.left",
        onSelect: () => open(child.id),
      }))} />}
  </>;
}

/** Read-only transcript for a synced conversation or a retired provider. */
export function ReplicaWorkspaceView({
  initialRun,
  workspace,
  mode,
  providerId,
  variant,
}: {
  initialRun?: Run | null;
  workspace: Workspace | null;
  mode: ModeId;
  providerId: string;
  variant: ProviderVariant;
}) {
  const dispatch = useAppDispatch();
  const historyOnly = providerId === LEGACY_COPILOT_PROVIDER_ID;
  const backendId = useAppSelector(
    (state) => state.backends.activeBackendId ?? "local",
  );
  const pendingRunId = useAppSelector((state) => state.workspace.pendingRunId);
  const { runId: routeRunId } = useParams<{ runId?: string }>();
  const workspaceId = mode === "developer" ? workspace?.id : undefined;
  const viewKey = workspaceViewKey({ backendId, mode, workspaceId });
  const savedTab = useAppSelector(({ workspace }) => workspace.workspaceViewKey === viewKey
    ? workspace.activeTab
    : workspace.workspaceViews[viewKey]?.activeTab);
  const { currentData: listedRuns = EMPTY_RUNS, isLoading: loadingList } =
    useGetRunsByWorkspaceQuery(
      {
        workspaceId: workspaceId ?? "",
        providerId: historyOnly ? providerId : undefined,
        mode,
        limit: 100,
      },
      { skip: !workspaceId || !!routeRunId },
    );
  const workspaceRuns = useMemo(() => listedRuns.filter((run) =>
    !run.sideChatParentId && run.mode === mode && (!historyOnly || run.providerId === providerId) &&
    (run.isReplica ? run.ownerBackendId === workspace?.ownerBackendId : historyOnly && !workspace?.isReplica)),
  [listedRuns, mode, providerId, historyOnly, workspace?.isReplica, workspace?.ownerBackendId]);
  const requested =
    routeRunId ??
    (workspaceRuns.some((run) => run.id === pendingRunId)
      ? pendingRunId
      : null) ??
    (workspaceRuns.some((run) => run.id === savedTab) ? savedTab : null) ??
    initialRun?.id ??
    workspaceRuns[0]?.id;
  const { currentData: freshRun } = useGetRunByIdQuery(requested ?? "", {
    skip: !requested,
  });
  const run =
    (freshRun && (historyOnly || freshRun.isReplica) && freshRun.mode === mode && (!historyOnly || freshRun.providerId === providerId) ? freshRun : undefined) ??
    (initialRun?.id === requested
      ? initialRun
      : workspaceRuns.find((row) => row.id === requested));
  const activeRunId = run?.id;
  const mainRunId = run?.sideChatParentId ?? activeRunId;
  const { status, run: hydration } = useBridgeRun(activeRunId, !!run?.isReplica);
  const owner = bridgeBackend(
    status,
    run?.ownerBackendId ?? workspace?.ownerBackendId,
  );
  const [cache] = useState(createRunCache);
  const transcript = useRunHistory(cache, activeRunId ?? null);
  const load = transcript.load;
  const end = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    dispatch(
      activateWorkspaceView({
        key: viewKey,
        workspaceId: workspaceId ?? null,
        providerId,
        rememberWorkspace: false,
      }),
    );
  }, [dispatch, viewKey, workspaceId, providerId]);
  useLayoutEffect(() => {
    if (!mainRunId) return;
    dispatch(setActiveTab(mainRunId));
    const ownerKey = runOwnerKey(backendId, mainRunId);
    dispatch(setComposerContextKey(ownerKey));
    dispatch(
      setRightPaneContextKey({ ownerKey, browserExpansionKey: ownerKey }),
    );
    if (pendingRunId === mainRunId) dispatch(clearPendingRunId());
  }, [dispatch, mainRunId, pendingRunId, backendId]);
  useEffect(() => {
    if (activeRunId) void load(activeRunId);
  }, [load, activeRunId, hydration?.ready]);
  const refresh = useCallback(() => {
    if (activeRunId) void load(activeRunId);
  }, [load, activeRunId]);
  useRunEventRefetch(activeRunId, refresh, 250);
  const runVariantName = run ? runVariant(run, variant) : variant;
  const header = useMemo(() => mode === "developer" && run
    ? <ProjectChatHeader title={run.title || run.goal || "Untitled chat"} variant={runVariantName}
      previousProviderIds={run.previousProviderIds} isActive>
        {run.isReplica && !historyOnly && <ReplicaChatNavigation key={run.id} run={run} />}
      </ProjectChatHeader>
    : null, [mode, run, runVariantName, historyOnly]);
  useSetMainHeader(header);
  const visibleRun = run
    ? {
        ...run,
        goal: run.goal ?? "",
        title: run.title ?? undefined,
        lastError: run.lastError ?? undefined,
        startedAt: run.startedAt == null ? undefined : new Date(run.startedAt),
        endedAt: run.endedAt == null ? undefined : new Date(run.endedAt),
        createdAt: new Date(run.createdAt),
      }
    : null;
  const turns =
    (activeRunId && transcript.runTurns[activeRunId]) || EMPTY_TURNS;
  const structuralPlan = useMemo(
    () =>
      parseStructuralPlanSnapshot(
        turns.find((turn) => turn.status === "active")?.metadata?.codexPlan,
      ),
    [turns],
  );
  const context = useMemo(
    () => historyOnly && !run?.isReplica
      ? { label: "Copilot history", online: false, runId: activeRunId }
      : { label: owner.label, online: owner.online, runId: activeRunId },
    [historyOnly, run?.isReplica, owner.label, owner.online, activeRunId],
  );
  return (
    <ReplicaViewContext.Provider value={context}>
      <div
        data-testid="replica-run-view"
        className="relative flex h-full flex-col overflow-hidden"
      >
        <div className="relative flex min-h-0 flex-1 flex-col rounded-b-2xl bg-primary dark:bg-primary-950">
          <div className="content-inset min-h-0 flex-1 overflow-hidden noscrollbar">
            {visibleRun ? (
              <WorkspaceEvents
                runs={[visibleRun]}
                activeTab={visibleRun.id}
                currentWorkspace={workspace}
                currentEvents={transcript.runEvents[visibleRun.id] ?? []}
                turns={turns}
                eventsEndRef={end as RefObject<HTMLDivElement>}
                issueTabs={[]}
                variant={getProviderVariant(runVariantName).variant}
                history={transcript.history}
              />
            ) : (
              <div
                className={`flex h-full flex-col items-center justify-center text-center ${CONTENT_COLUMN_GUTTER}`}
              >
                <span className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-primary-100 text-primary-500 dark:bg-primary-900 dark:text-primary-400">
                  <Chat aria-hidden="true" className="size-6" />
                </span>
                <Text
                  size="s"
                  weight="medium"
                  className="max-w-sm text-balance"
                >
                  {loadingList
                    ? "Loading conversations…"
                    : `No conversations in ${workspace?.name ?? "this workspace"}`}
                </Text>
                {!loadingList && !historyOnly && (
                  <>
                    <Text
                      size="xs"
                      tone="muted"
                      className="mt-1 max-w-sm text-balance"
                    >
                      {owner.label}
                    </Text>
                    <Text
                      size="xs"
                      tone="muted"
                      className="mt-2 max-w-xs text-balance"
                    >
                      Chats started there appear here once they sync.
                    </Text>
                  </>
                )}
              </div>
            )}
          </div>
          {historyOnly && (
            <div className="px-4 py-3 text-center text-xs text-primary-500">
              Copilot history is read-only. Select another space to start a new chat.
            </div>
          )}
          {visibleRun && !historyOnly && (
            <div className="content-inset">
              <div className={CONTENT_COLUMN_GUTTER}>
                {isReplicaLive(visibleRun, owner) && (
                  <TodoSummaryBar
                    events={transcript.runEvents[visibleRun.id] ?? []}
                    structuralPlan={structuralPlan}
                    variant={runVariantName}
                  />
                )}
                <ReplicaComposerBar
                  run={run}
                  owner={owner}
                  status={status}
                  hydration={hydration}
                  variant={runVariantName}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </ReplicaViewContext.Provider>
  );
}
