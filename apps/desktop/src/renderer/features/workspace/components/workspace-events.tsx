import type { Assistant } from "@mains/contracts/assistants";
import { runHandoffSourceId } from "@mains/contracts/run-handoff";
import type { PlanDecisionResult } from "@mains/contracts/plan-decision";
import { Fragment, type ReactNode, RefObject, useMemo, useRef, useState, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect } from "react";
import { CHAT_SEARCH_QUERY_LIMIT } from "@mains/contracts/search";
import type { RunHistoryCursor } from "@mains/contracts/runs";
import { PaneFocusContext } from "@/hooks/pane-context";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { matchesKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";
import { getCommandMenuOpen } from "@/features/command-menu/command-menu-bridge";
import { BrowserFindBar } from "./browser-find-bar";
import { useChatSearch } from "../hooks/use-chat-search";
import { chatSearchArtifactId, highlightChatMatch } from "../lib/chat-search-highlight";
import { OpenWorkspaceEditorPaneContext } from "@/components/layout/split/context";
import {
  ToolCallGroup,
  InfoGroup,
  groupEvents,
  reconcileEventGroups,
  isPlanToolCallGroup,
  toolEventPlanName,
  type EventGroup,
} from "./tools/tool-call-group";
import { ToolCallItem } from "./tools/tool-call-item";
import { ContextCompactionActivity, ContextCompactionSeparator } from "./context-compaction-separator";
import { ModelChangeNotice } from "./model-change-notice";
import { PlanDisplay } from "./tools/plan-display";
import { demoteStaleRunningTools } from "./tools/_shared";
import { EditorContent } from "./editor-content";
import { IssueTabContent } from "./issue-tab-content";
import { TurnRail } from "./turn-rail";
import type { TranscriptHistory } from "../hooks/use-run-history";
import type { ProviderVariant } from "@/lib/provider-variants";
import { useTranscriptScroll } from "../hooks/use-transcript-scroll";
import { useRunActivity } from "../hooks/use-run-activity";
import { RealtimeVoiceBar } from "./realtime-voice-bar";
import { projectVoiceTranscriptEvents } from "../lib/voice-transcript-view";
import { assistantTranscriptGroups, isAssistantReplyStreaming } from "../lib/assistant-transcript-view";
import { AssistantTypingIndicator } from "./assistant-typing-indicator";
import { CONTENT_COLUMN_GUTTER, CONTENT_COLUMN_WIDTH } from "../lib/content-column";
import { buildTurnMarkers, type TurnMarker } from "../lib/turn-markers";
import { useModeConfig } from "@/hooks/use-mode-config";
import type { Run, RunEvent, Workspace } from "../types";
import type {
  IssueWithEntity,
  RunTurn,
  ModelUsageEntry,
} from "@/lib/redux/api";
import {
  buildTurnRenderRows,
  matchTurnsToGroups,
  matchPromptTurns,
  isUserPromptGroup,
  hasLatestAssistantReply,
  lastPromptSuggestionIndex,
  type SessionInfo,
} from "../lib/transcript-rows";
import type { ForkTarget } from "../lib/fork-conversation";

const EMPTY_TURNS: RunTurn[] = [];
import { isIssueTab, getIssueEntityId, isNewRunTab } from "../lib/repo-utils";
import { AsciiLoader } from "./ascii-loader";
import { WorktreeCard, type WorktreeView } from "./worktree-card";
import { selectActiveTool } from "../lib/select-active-tool";
import { selectActiveCompaction } from "../lib/select-active-compaction";
import { ProviderAuthNotice } from "./provider-auth-notice";
import { classifyRunErrorKind } from "../../../../shared/run-errors";
import { ArrowUp, BrowserCursor, ChevronDown } from "@/components/ui/icons";
import {
  useGetAppSettingsQuery,
  useGetProviderAccountInfoQuery,
  useGetProviderModelsQuery,
} from "@/lib/redux/api";
import { getProviderVariant, getProviderVariantById } from "@/lib/provider-variants";
import { isDocumentRenderImage } from "@/lib/document-viewer";
import { dedupeGeneratedImageCopies } from "../lib/dedupe-generated-images";
import { Button, Text, Tooltip, toast } from "@/components/ui";
import { formatCostFromMicros, formatDurationMs } from "@/lib/format";
import { ReplySelectionMenu } from "./reply-selection-menu";
import { ResponseFooter } from "./response-footer";
import { RunHandoffSource } from "./run-handoff-source";
import type { FollowUpAnchor } from "./follow-up-suggestion";
import { PromptSuggestionChips } from "./prompt-suggestion-chips";
import { TurnChangesCard } from "./turn-changes-card";
import { TranscriptList, type TranscriptListRow } from "./transcript-list";
import { createTranscriptViewCache, TranscriptItemScope, TranscriptViewProvider, useTranscriptValue } from "../lib/transcript-view-state";
import { useReplicaView } from "@/hooks/use-replica-view";
import { ToolActivityPresenceProvider } from "../lib/tool-activity-presence";

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * Assistant-error codes an auth notice already speaks for. Anything else the
 * provider reports (billing, a missing model) has no notice of its own, so its
 * log line stays.
 */
const AUTH_ASSISTANT_ERRORS = new Set(["authentication_failed", "oauth_org_not_allowed"]);


/** Single model usage block */
function ModelUsageBlock({ modelName, usage }: { modelName: string; usage: ModelUsageEntry }) {
  return (
    <div className="space-y-0.5">
      <Text as="div" size="xxs" tone="inherit" className="opacity-70 flex justify-between gap-4">
        <span>{modelName}</span>
        <span>${usage.costUSD.toFixed(4)}</span>
      </Text>
      <div className="flex justify-between gap-4">
        <span className="opacity-60">Input</span>
        <span>{formatNumber(usage.inputTokens)}</span>
      </div>
      <div className="flex justify-between gap-4">
        <span className="opacity-60">Output</span>
        <span>{formatNumber(usage.outputTokens)}</span>
      </div>
      {usage.cacheReadInputTokens > 0 && (
        <div className="flex justify-between gap-4">
          <span className="opacity-60">Cache read</span>
          <span>{formatNumber(usage.cacheReadInputTokens)}</span>
        </div>
      )}
      {usage.cacheCreationInputTokens > 0 && (
        <div className="flex justify-between gap-4">
          <span className="opacity-60">Cache write</span>
          <span>{formatNumber(usage.cacheCreationInputTokens)}</span>
        </div>
      )}
    </div>
  );
}

/** Build rich usage content for the tooltip */
function UsageTooltipContent({ turn }: { turn: RunTurn }) {
  const modelEntries = turn.modelUsage ? Object.entries(turn.modelUsage) : [];
  const hasPerModel = modelEntries.length > 0;

  return (
    <Text as="div" size="xs" tone="inherit" className="space-y-1 min-w-44">

      {hasPerModel ? (
        <>
          {modelEntries.map(([name, usage], idx) => (
            <div key={name}>
              {idx > 0 && <div className="border-t border-current/15 my-1" />}
              <ModelUsageBlock modelName={name} usage={usage} />
            </div>
          ))}
        </>
      ) : (
        <>
          {turn.model && (
            <Text as="div" size="xxs" tone="inherit" className="opacity-70 mb-1">{turn.model}</Text>
          )}
          <div className="border-t border-current/15 pt-1 space-y-0.5">
            {turn.inputTokens != null && (
              <div className="flex justify-between gap-4">
                <span className="opacity-60">Input</span>
                <span>{formatNumber(turn.inputTokens)}</span>
              </div>
            )}
            {turn.outputTokens != null && (
              <div className="flex justify-between gap-4">
                <span className="opacity-60">Output</span>
                <span>{formatNumber(turn.outputTokens)}</span>
              </div>
            )}
            {turn.cacheReadTokens != null && (
              <div className="flex justify-between gap-4">
                <span className="opacity-60">Cache read</span>
                <span>{formatNumber(turn.cacheReadTokens)}</span>
              </div>
            )}
            {turn.cacheWriteTokens != null && (
              <div className="flex justify-between gap-4">
                <span className="opacity-60">Cache write</span>
                <span>{formatNumber(turn.cacheWriteTokens)}</span>
              </div>
            )}
          </div>
        </>
      )}
      {turn.costMicros != null && (
        <Text as="div" size="inherit" tone="inherit" weight="medium" className="border-t border-current/15 pt-1 flex justify-between gap-4">
          <span className="opacity-60">Total</span>
          <span>{formatCostFromMicros(turn.costMicros)}</span>
        </Text>
      )}
    </Text>
  );
}

/** Session time bar with dot separator, copy button, fork button, and usage tooltip */
function SessionTimeBar({
  info,
  sideChatParentId,
  onFork,
  revealOnHover = false,
}: {
  info: SessionInfo;
  sideChatParentId?: string;
  onFork?: () => void;
  revealOnHover?: boolean;
}) {
  const turn = info.turn;
  const hasUsage = turn && (turn.inputTokens || turn.outputTokens || turn.cacheReadTokens || turn.cacheWriteTokens || turn.costMicros);

  return (
    <ResponseFooter sideChatParentId={sideChatParentId} content={info.responseContent} receivedAt={info.receivedAt} revealOnHover={revealOnHover} onFork={onFork}
      duration={info.elapsed <= 0 ? undefined : hasUsage ? (
        <Tooltip
          content={<UsageTooltipContent turn={turn} />}
          position="top-right"
          className="whitespace-normal max-w-none"
        >
          <span className="cursor-default">{formatDurationMs(info.elapsed)}</span>
        </Tooltip>
      ) : (
        <span>{formatDurationMs(info.elapsed)}</span>
      )} />
  );
}

/**
 * Group `displayEvents` and reconcile against the previous result, so unchanged
 * groups keep referential identity across streamed tokens (see
 * `reconcileEventGroups`). The output is fully determined by `displayEvents`, so
 * the render-phase ref here is an idempotent memoization cell — the React-blessed
 * use of refs during render for caching. The lint rule is conservative about ref
 * reads in render, hence the scoped disable.
 */
/* eslint-disable react-hooks/refs */
function useReconciledGroups(displayEvents: RunEvent[], providerId: Run["providerId"]): EventGroup[] {
  const prevGroupsRef = useRef<EventGroup[] | null>(null);
  return useMemo(() => {
    const reconciled = reconcileEventGroups(
      prevGroupsRef.current,
      groupEvents(displayEvents, providerId),
    );
    prevGroupsRef.current = reconciled;
    return reconciled;
  }, [displayEvents, providerId]);
}
/* eslint-enable react-hooks/refs */

/** `isRunInProgress`: true only when this row is the last render row while the run is active (see map). */
function AgentTurnMessagesAccordion({
  previousSegments,
  planBreakoutIndices,
  messageBreakoutIndices,
  lastSegment,
  previousMessageCount,
  previousToolSummary,
  renderGroup,
  isRunInProgress,
  showSearchMatch,
}: {
  previousSegments: number[][];
  planBreakoutIndices: number[];
  messageBreakoutIndices: number[];
  lastSegment: number[];
  previousMessageCount: number;
  previousToolSummary: string;
  renderGroup: (index: number) => ReactNode;
  isRunInProgress: boolean;
  showSearchMatch: boolean;
}) {
  const [open, setOpen] = useTranscriptValue("turn-open", false);

  useEffect(() => {
    if (!isRunInProgress) return;
    queueMicrotask(() => setOpen(false));
  }, [isRunInProgress, setOpen]);

  useLayoutEffect(() => {
    if (!showSearchMatch || isRunInProgress) return;
    let current = true;
    queueMicrotask(() => { if (current) setOpen(true); });
    return () => { current = false; };
  }, [isRunInProgress, setOpen, showSearchMatch]);

  const expanded = isRunInProgress || open || showSearchMatch;

  const messageLabel =
    previousMessageCount === 0
      ? ""
      : previousMessageCount === 1
        ? "1 message"
        : `${previousMessageCount} messages`;
  const parts = [messageLabel, previousToolSummary].filter(Boolean);
  const label = parts.length > 0 ? parts.join(" · ") : "tool calls";

  const previousInner = (
    <div className="space-y-4">
      {previousSegments.flatMap((range) =>
        range.map((i) => (
          <Fragment key={`acc-prev-${i}`}>{renderGroup(i)}</Fragment>
        )),
      )}
    </div>
  );

  return (
    <div className={`flex flex-col ${isRunInProgress ? "gap-0" : "gap-4"}`}>
      <div
        className={`grid transition-all duration-300 ease-out ${
          isRunInProgress ? "grid-rows-[0fr] opacity-0 pointer-events-none" : "grid-rows-[1fr] opacity-100"
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className=" pb-1">
            <Button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={expanded}
              className="group w-full flex flex-wrap items-center gap-x-1 gap-y-0.5 text-left text-s text-primary-600 dark:text-primary-400 font-sans cursor-pointer hover:text-primary-800 dark:hover:text-primary-200 transition-colors"
            >
              <span className="min-w-0 wrap-break-word">{label}</span>
              <ArrowUp
                className={`size-3.5 shrink-0 translate-y-px opacity-70 transition-transform duration-300 ease-out ${expanded ? "rotate-180" : "rotate-90"}`}
              />
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <div
          className={`grid ${showSearchMatch ? "" : "transition-all duration-300 ease-out"} ${
            expanded
              ? "grid-rows-[1fr] opacity-100"
              : "grid-rows-[0fr] opacity-0 pointer-events-none"
          }`}
        >
          <div className="min-h-0 overflow-hidden">{expanded ? previousInner : null}</div>
        </div>
        {messageBreakoutIndices.length > 0 && (
          <div className="space-y-4">
            {messageBreakoutIndices.map((i) => (
              <Fragment key={`acc-msg-${i}`}>{renderGroup(i)}</Fragment>
            ))}
          </div>
        )}
        {planBreakoutIndices.length > 0 && (
          <div className="space-y-4">
            {planBreakoutIndices.map((i) => (
              <Fragment key={`acc-plan-${i}`}>{renderGroup(i)}</Fragment>
            ))}
          </div>
        )}
        <div className="space-y-4">
          {lastSegment.map((i) => (
            <Fragment key={`acc-last-${i}`}>{renderGroup(i)}</Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

interface WorkspaceEventsProps {
  /** Assistant conversations omit workspace edit/review controls. */
  hideTurnChanges?: boolean;
  appearance?: "default" | "assistant";
  assistant?: Pick<Assistant, "id" | "name" | "avatar">;
  mode?: Run["mode"];
  runs: Run[];
  activeTab: "editor" | string;
  currentEvents: RunEvent[];
  isSubmitting?: boolean;
  currentWorkspace: Workspace | null;
  eventsEndRef: RefObject<HTMLDivElement>;
  issueTabs: IssueWithEntity[];
  turns?: RunTurn[];
  variant?: ProviderVariant;
  onForkRun?: (sourceRunId: string, target?: ForkTarget) => Promise<string | null>;
  onSuggestionSelect?: (suggestion: string) => void;
  onFollowUpAnchorChange?: (anchor: FollowUpAnchor | null) => void;
  onApplyPlan?: (toolCallId: number) => Promise<PlanDecisionResult>;
  onDismissPlan?: (toolCallId: number) => Promise<PlanDecisionResult>;
  onRevisePlan?: (toolCallId: number, feedback: string) => Promise<PlanDecisionResult>;
  pendingPlanApprovalId?: string;
  /** Questions and approvals already present their own waiting UI. */
  hasPendingUserInput?: boolean;
  floatingChat?: boolean;
  history?: TranscriptHistory;
}

// The transcript list remounts when the first prompt becomes a saved run.
// Keep this short visual minimum across that boundary, once per new send.
function usePreparingWorktreeId(first: RunEvent | undefined) {
  const [intro, setIntro] = useState<{ promptId: string; workspaceId?: string }>();
  if (first?.worktree && first.id.startsWith("pending-prompt:") && first.id !== intro?.promptId) {
    setIntro({ promptId: first.id, workspaceId: first.worktree.workspaceId });
  }
  useEffect(() => {
    if (!intro?.workspaceId) return;
    const timer = setTimeout(() => setIntro({ promptId: intro.promptId }), 500);
    return () => clearTimeout(timer);
  }, [intro]);
  return intro?.workspaceId;
}

export function WorkspaceEvents({
  hideTurnChanges = false,
  appearance = "default",
  assistant,
  hasPendingUserInput = false,
  mode,
  runs,
  activeTab,
  currentEvents,
  currentWorkspace,
  isSubmitting = false,
  eventsEndRef,
  issueTabs,
  turns = EMPTY_TURNS,
  variant = "claude",
  onForkRun,
  onSuggestionSelect,
  onFollowUpAnchorChange,
  onApplyPlan,
  onDismissPlan,
  onRevisePlan,
  pendingPlanApprovalId,
  floatingChat = false,
  history,
}: WorkspaceEventsProps) {
  const replica = useReplicaView();
  const openFilePane = useContext(OpenWorkspaceEditorPaneContext);
  const descriptor = getProviderVariant(variant);
  const isEditorActive = activeTab === "editor" && !isSubmitting;
  const isIssueActive = isIssueTab(activeTab);
  const isNewRunActive = isNewRunTab(activeTab);
  const activeIssue = isIssueActive
    ? issueTabs.find((t) => t.issue.entityId === getIssueEntityId(activeTab))
    : null;
  const isRunTabActive =
    !isEditorActive && !isIssueActive && (!isNewRunActive || isSubmitting);

  // Check if current run is still running
  const activeRun = runs.find((r) => r.id === activeTab);
  const transcriptProviderId = activeRun?.providerId ?? descriptor.providerId;
  const sourceRunId = runHandoffSourceId(activeRun?.configSnapshot);
  const [viewCache] = useState(createTranscriptViewCache);
  // The first prompt is replaced by persisted history while details may
  // already be open. Keep the disclosure tied to its checkout across the swap.
  const [worktreeView, setWorktreeView] = useState<{ workspaceId: string; view: WorktreeView }>();
  const preparingWorktreeId = usePreparingWorktreeId(currentEvents[0]);
  const preparingWorktree = isSubmitting && !activeRun && !!currentEvents[0]?.worktree;
  // A new worktree moves through new-run, editor and the selected run while
  // displaying the same first message. Keep its list and scroll position mounted.
  const firstId = currentEvents[0]?.id;
  const transcriptKey = firstId?.startsWith("pending-prompt:") ? firstId : activeTab;
  const transcriptView = useMemo(() => isRunTabActive ? viewCache.get(transcriptKey) : null, [isRunTabActive, transcriptKey, viewCache]);
  const { data: providerModels = [], refetch: refetchModels, isFetching: isFetchingModels } = useGetProviderModelsQuery(
    transcriptProviderId,
    { skip: !!replica || !activeRun },
  );

  // The composer handles signed-out accounts. A run can still fail with an
  // expired token or invalid API key while the CLI reports an account.
  const authProvider = getProviderVariantById(transcriptProviderId) ?? descriptor;
  const {
    currentData: providerAccountInfo,
    refetch: refetchAccountInfo,
    isFetching: isFetchingAccountInfo,
  } = useGetProviderAccountInfoQuery(transcriptProviderId, { refetchOnFocus: false, skip: !!replica });
  const providerSignedOut =
    !!providerAccountInfo && providerAccountInfo.account === null;
  const activeRunFailedOnAuth =
    activeRun?.status === "failed" &&
    classifyRunErrorKind(activeRun.lastError) === "auth";
  const recheckAuth = async () => {
    const [account, models] = await Promise.all([refetchAccountInfo(), refetchModels()]);
    if (account.isError || models.isError) {
      toast.error(`Couldn’t check access to ${authProvider.label}. Try again.`);
    } else if (account.data?.account) {
      toast(`${authProvider.label} found your account. Resend your message to verify access.`);
    }
  };
  const isRunning =
    (isSubmitting || activeRun?.status === "running" || activeRun?.status === "queued") && (!replica || replica.online === true);
  const activity = useRunActivity(activeRun?.providerId === "codex" && activeRun.status === "running" ? activeRun.id : null);
  const sleeping = !hasPendingUserInput && activity.some((stream) => stream.kind === "sleep");
  const isRunCompleted =
    activeRun?.status === "succeeded" ||
    activeRun?.status === "failed" ||
    activeRun?.status === "canceled";

  // Read showToolCalls setting
  const { data: appSettings } = useGetAppSettingsQuery();
  const showToolCalls = appSettings?.showToolCalls !== false;

  // Drop document-render preview images (e.g. the per-page PNGs emitted while
  // generating a .docx/.pptx) so a document run doesn't spam image cards. Only
  // applies when the run actually produced a document — pure image runs are
  // untouched.
  const displayEvents = useMemo(() => {
    if (!isRunTabActive) return [];
    const docPaths = currentEvents
      .filter((e) => e.type === "artifact" && e.metadata?.kind === "document")
      .map((e) => (e.metadata?.path as string | undefined) ?? "")
      .filter(Boolean);
    const filtered =
      docPaths.length === 0
        ? currentEvents
        : currentEvents.filter((e) => {
            if (e.type === "artifact" && e.metadata?.kind === "image") {
              const imgPath = (e.metadata?.path as string | undefined) ?? "";
              if (isDocumentRenderImage(imgPath, docPaths)) return false;
            }
            return true;
          });
    // An auth failure that took the whole run down already gets a notice with a
    // Sign in button — either here or above the composer. The driver's log line
    // is the signal for the case that notice never covers: an auth failure the
    // run recovered from, which leaves the status untouched.
    const deduped = activeRunFailedOnAuth
      ? filtered.filter(
          (e) =>
            !(
              e.type === "log" &&
              e.metadata?.source === "assistant_error" &&
              AUTH_ASSISTANT_ERRORS.has(e.metadata?.error as string)
            ),
        )
      : filtered;
    // Stop finished tools from spinning until the run-end sweep resolves their
    // status (providers don't all emit per-tool completions). Runs on the
    // display-ordered list so "later event" matches what the user actually sees.
    return projectVoiceTranscriptEvents(
      demoteStaleRunningTools(dedupeGeneratedImageCopies(deduped)),
      turns,
    );
  }, [currentEvents, activeRunFailedOnAuth, turns, isRunTabActive]);

  // Group events for CLI-style display, reconciled so unchanged groups keep
  // their object identity across streamed tokens — that's what lets the memoized
  // InfoGroup / ToolCallGroup rows skip re-rendering while only the live
  // (changing) group updates.
  const allEventGroups = useReconciledGroups(displayEvents, activeRun?.providerId ?? descriptor.providerId);

  // Filter out tool_calls groups when setting is off — except plan groups, which stay visible
  // so Apply / Dismiss remain accessible regardless of the toggle.
  const eventGroups = useMemo(
    () => appearance === "assistant" ? assistantTranscriptGroups(allEventGroups) : showToolCalls
      ? allEventGroups
      : allEventGroups.filter((g) => (g.type !== "tool_calls" && g.type !== "browser_activity") || isPlanToolCallGroup(g)),
    [allEventGroups, showToolCalls, appearance],
  );

  // Session times: index-based map of "show session bar after this group index"
  const sessionTimes = useMemo(
    () => matchTurnsToGroups(eventGroups, turns, activeRun?.startedAt, isRunCompleted, appearance === "assistant" ? "conversation" : "turns"),
    [eventGroups, turns, activeRun?.startedAt, isRunCompleted, appearance],
  );
  // The run can switch providers before its refreshed history arrives. Keep
  // the fallback tied to the displayed turns until their provider stamps arrive.
  const [historyProviders] = useState(() => new WeakMap<RunTurn[], string>());
  const historyProviderId = historyProviders.get(turns) ?? activeRun?.providerId;
  useEffect(() => {
    if (turns.length && historyProviderId) historyProviders.set(turns, historyProviderId);
  }, [historyProviders, turns, historyProviderId]);
  const { promptProviders, modelChanges } = useMemo(
    () => matchPromptTurns(eventGroups, turns, historyProviderId),
    [eventGroups, turns, historyProviderId],
  );

  // Providers without per-turn forks can only branch the latest session.
  const lastSessionIndex = useMemo(() => {
    let last = -1;
    for (const idx of sessionTimes.keys()) {
      if (idx > last) last = idx;
    }
    return last;
  }, [sessionTimes]);

  const lastSuggestionIndex = useMemo(() => lastPromptSuggestionIndex(eventGroups), [eventGroups]);
  const lastSuggestionGroup = eventGroups[lastSuggestionIndex];
  const storedSuggestions = useMemo(() => lastSuggestionGroup?.events
    .filter((event) => !!event.content)
    .map((event) => ({
      prompt: event.content,
      label: typeof event.metadata?.label === "string" ? event.metadata.label : undefined,
    })) ?? [], [lastSuggestionGroup]);

  const editableParentId = !replica && !activeRun?.isReplica ? activeRun?.sideChatParentId : undefined;
  const canFork = !activeRun?.sideChatParentId && !!onForkRun && isRunCompleted && !isRunning && !replica && !activeRun?.isReplica &&
    !activeRun?.configSnapshot?.handoffPending;

  const modeConfig = useModeConfig(mode);
  const showTurnChanges = modeConfig.showTurnChanges && !hideTurnChanges && appearance !== "assistant";
  const turnRenderRows = useMemo(
    () => buildTurnRenderRows(eventGroups, appearance === "assistant" ? "conversation" : "turns"),
    [eventGroups, appearance],
  );
  const hasTranscript = turnRenderRows.length > 0 || isRunning || Boolean(history?.error);
  const hasRunContent = isRunTabActive && hasTranscript;
  const canAttachFollowUp = onFollowUpAnchorChange && !replica && !isRunning && !history?.historical;
  const storedFollowUp = canAttachFollowUp && descriptor.supportsStoredSuggestionActions && isRunCompleted && storedSuggestions.length
    ? storedSuggestions : undefined;
  const showSampledFollowUp = canAttachFollowUp && descriptor.supportsFollowUpSuggestions && activeRun?.status === "succeeded" &&
    hasLatestAssistantReply(eventGroups);
  const activeRunId = activeRun?.id;
  const attachFollowUp = useCallback((element: HTMLDivElement | null) => {
    // The composer renders the controls at this transcript position.
    onFollowUpAnchorChange?.(element && activeRunId ? { element, runId: activeRunId, suggestions: storedFollowUp } : null);
  }, [activeRunId, onFollowUpAnchorChange, storedFollowUp]);

  // Left-edge navigator: one tick per user message. Built from the same groups
  // the transcript renders, so it can address a turn by group index.
  const turnMarkers = useMemo(() => buildTurnMarkers(eventGroups), [eventGroups]);
  const { container: transcriptRef, onScroll: onTranscriptScroll, page: pageHistory, onResize: onTranscriptResize, landOnMessage } = useTranscriptScroll(
    transcriptKey, currentEvents, hasRunContent, history, transcriptView,
  );
  const canSearch = isRunTabActive && !!activeRunId && !!history?.loadAt && (!replica || replica.online === true);
  const search = useChatSearch(canSearch ? activeRunId : null);
  const hitId = search.hit?.id;
  const hitTime = search.hit?.timestamp;
  const matchCursor = useMemo<RunHistoryCursor | undefined>(() => hitId === undefined || hitTime === undefined
    ? undefined : { id: hitId, timestamp: hitTime, source: "artifact" }, [hitId, hitTime]);
  const [landing, setLanding] = useState<{ cursor: RunHistoryCursor; error?: string }>();
  const landingError = landing?.cursor === matchCursor ? landing?.error : undefined;
  const selectedArtifact = matchCursor && landing?.cursor === matchCursor && !landingError ? matchCursor.id : undefined;
  const searchBar = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const restoreSearchFocus = useRef(false);
  const paneFocused = useContext(PaneFocusContext);
  const findShortcut = useKeyboardShortcutBinding("chat.find");
  const handleFindShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || getCommandMenuOpen() ||
        !matchesKeyboardShortcut(event, findShortcut)) return;
    if (event.target instanceof Element && event.target.closest(
      'diffs-container, .cm-editor, .monaco-editor, .xterm, [data-browser-panel], [role="dialog"], [data-shortcut-recorder]',
    )) return;
    event.preventDefault();
    const input = searchBar.current?.querySelector("input");
    if (input) {
      input.focus();
      input.select();
    } else {
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      search.show();
    }
  });
  useEffect(() => {
    if (!canSearch || !paneFocused) return;
    const onKeyDown = (event: KeyboardEvent) => handleFindShortcut(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canSearch, paneFocused]);
  useLayoutEffect(() => {
    if (search.open || !restoreSearchFocus.current) return;
    restoreSearchFocus.current = false;
    const previous = previousFocus.current;
    if (previous?.isConnected) previous.focus();
    previousFocus.current = null;
  }, [search.open]);

  const loadSearchMatch = useEffectEvent(async (hit: RunHistoryCursor, signal: AbortSignal) => {
    if (!eventGroups.some(group => chatSearchArtifactId(group.events[0]) === hit.id)) {
      await history?.loadAt?.(hit, signal);
    }
  });
  useEffect(() => {
    if (!matchCursor) return;
    const request = new AbortController();
    void loadSearchMatch(matchCursor, request.signal).then(
      () => { if (!request.signal.aborted) setLanding({ cursor: matchCursor }); },
      () => { if (!request.signal.aborted) setLanding({ cursor: matchCursor, error: "Couldn't load message" }); },
    );
    return () => request.abort();
  }, [matchCursor]);

  const scrolledMatch = useRef<typeof search.hit>(undefined);
  const paintSearchMatch = useEffectEvent((message: HTMLElement, hit: NonNullable<typeof search.hit>) => {
    const highlight = highlightChatMatch(message, search.query.trim(), hit.occurrence);
    if (scrolledMatch.current !== hit) {
      landOnMessage(highlight.target);
      scrolledMatch.current = hit;
    }
    return highlight.clear;
  });
  useLayoutEffect(() => {
    if (!selectedArtifact || !matchCursor || !search.hit) { scrolledMatch.current = undefined; return; }
    const message = transcriptRef.current?.querySelector<HTMLElement>(`[data-search-artifact="${selectedArtifact}"]`);
    if (message) return paintSearchMatch(message, search.hit);
    // A history projection can replace an artifact with another presentation.
    const ticket = requestAnimationFrame(() => setLanding({ cursor: matchCursor, error: "Message unavailable" }));
    return () => cancelAnimationFrame(ticket);
  }, [selectedArtifact, eventGroups, matchCursor, search.hit, transcriptRef]);
  const scrollToTurn = useCallback((marker: TurnMarker) => {
    transcriptRef.current
      ?.querySelector(`[data-group-index="${marker.index}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [transcriptRef]);

  /** User messages grouped as `info` + user-prompt — must stay in sync with `turns` length when events are up to date. */
  const userPromptGroupCount = useMemo(
    () => eventGroups.reduce((n, g) => n + (isUserPromptGroup(g) ? 1 : 0), 0),
    [eventGroups],
  );

  /**
   * After `continueRun`, main creates a new active turn before user-prompt artifacts appear in the
   * event list. In that gap, the last render row can still be the *previous* turn's accordion; without
   * this guard, `isRunInProgress` would force it open.
   */
  const suppressLiveAccordionForStaleEvents = useMemo(() => {
    if (!isRunning || turns.length === 0) return false;
    return turns.length > userPromptGroupCount;
  }, [isRunning, turns.length, userPromptGroupCount]);

  const activeCompaction = useMemo(() => isRunning && !history?.historical
    ? selectActiveCompaction(displayEvents) : undefined, [isRunning, history?.historical, displayEvents]);

  const renderGroupAt = useCallback(
    (index: number) => {
      const group = eventGroups[index];
      if (!group) return null;
      const modelChange = modelChanges.get(index);
      const firstEvent = group.events[0];
      if (group.type === "worktree" && firstEvent?.worktree) {
        const summary = firstEvent.worktree;
        return <WorktreeCard key={group.id} summary={summary} pending={firstEvent.id.startsWith("pending-prompt:")}
          workspace={currentWorkspace} readOnly={!!replica || !!currentWorkspace?.isReplica || !!activeRun?.isReplica}
          showPreparing={preparingWorktreeId === summary.workspaceId}
          view={worktreeView?.workspaceId === summary.workspaceId ? worktreeView.view : "auto"}
          onViewChange={(view) => setWorktreeView({ workspaceId: summary.workspaceId, view })} />;
      }
      const searchArtifact = chatSearchArtifactId(firstEvent);
      const isMateWelcome = appearance === "assistant" && firstEvent?.metadata?.source === "assistant_welcome";
      const sessionBarForThis = isMateWelcome ? undefined : sessionTimes.get(index);
      const artifactId = sessionBarForThis?.forkMessageArtifactId;
      const target: ForkTarget | undefined = variant === "codex" ? sessionBarForThis?.forkTurnId
        : variant === "claude" && artifactId ? { lastMessageArtifactId: artifactId } : undefined;
      const forkHere = canFork && activeRun && !sessionBarForThis?.turn?.metadata?.handoffProviderId &&
        (variant === "codex" || variant === "claude" ? !!target : index === lastSessionIndex && !history?.historical)
        ? () => { void onForkRun(activeRun.id, target); }
        : undefined;
      const mateReply = appearance === "assistant" && group.type === "response" && firstEvent?.metadata?.kind === "report" &&
        !isMateWelcome && firstEvent.metadata.source !== "codex_async_questions" && firstEvent.metadata.source !== "assistant_assignment" &&
        firstEvent.metadata.streaming !== true && firstEvent.content.trim() ? firstEvent : undefined;
      const planToolName =
        group.type === "tool_calls" && group.events.length === 1
          ? toolEventPlanName(group.events[0])
          : null;
      const planRequestId = firstEvent?.metadata?.planApprovalRequestId;
      // The turn's changes card sits where its session bar does: right after
      // the turn's last group, so it reads as the turn's outcome.
      const turnForBar = sessionBarForThis?.turn;
      const turnChangesCard =
        showTurnChanges && activeRun && turnForBar?.changes ? (
          <TurnChangesCard
            runId={activeRun.id}
            turnId={turnForBar.id}
            changes={turnForBar.changes}
            canUndo={!isRunning}
          />
        ) : null;
      const info = <InfoGroup group={group} bubble={appearance === "assistant"} runId={activeRun?.id}
        providerId={promptProviders.get(index) ?? transcriptProviderId} floatingChat={floatingChat} />;

      return (
        <TranscriptItemScope key={group.id} id={group.id}>
          {modelChange && appearance !== "assistant" && (
            <ModelChangeNotice {...modelChange} variant={variant} models={providerModels} />
          )}
          {group.type === "prompt_suggestion" ? (
            <>
              {turnChangesCard}
              {sessionBarForThis && (
                <SessionTimeBar
                  sideChatParentId={editableParentId}
                  info={sessionBarForThis}
                  revealOnHover={appearance === "assistant"}
                  onFork={forkHere}
                />
              )}
              {isRunCompleted && index === lastSuggestionIndex && (storedFollowUp
                ? <div ref={attachFollowUp} className="empty:hidden" />
                : onSuggestionSelect && <PromptSuggestionChips suggestions={storedSuggestions} providerId={transcriptProviderId}
                    mateBubble={appearance === "assistant"} onSelect={onSuggestionSelect} />)}
            </>
          ) : group.type === "context_compaction" ? (
            group.isRunning ? (
              <ContextCompactionActivity active={activeCompaction?.id === group.events[0].id} />
            ) : <ContextCompactionSeparator />
          ) : group.type === "mcp_app" ? (
            <ToolCallItem event={group.events[0]} isCompact={false} presentation={appearance === "assistant" ? "card" : "tool"} />
          ) : group.type === "browser_activity" ? (
            <Text as="div" size="s" tone="subtle" className="flex min-w-0 items-center gap-1.5 py-1">
              <BrowserCursor aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate" title={group.browserActivityTitle}>{group.browserActivityTitle}</span>
            </Text>
          ) : group.type === "tool_calls" ? (
            planToolName === "plan" ||
            planToolName === "create plan" ||
            planToolName === "exitplanmode" ? (
              <PlanDisplay
                key={`${activeRun?.id}:${group.events[0].id}`}
                event={group.events[0]}
                interactionMode={
                  planRequestId || (variant === "claude" && planToolName === "exitplanmode")
                    ? "live-approval"
                    : "follow-up"
                }
                hasPendingApproval={!!pendingPlanApprovalId && (!planRequestId || pendingPlanApprovalId === planRequestId)}
                isRunActive={isRunning}
                onApplyPlan={onApplyPlan}
                onDismissPlan={onDismissPlan}
                onRevisePlan={planRequestId ? onRevisePlan : undefined}
              />
            ) : (
              <ToolCallGroup group={group} />
            )
          ) : searchArtifact ? (
            <div data-search-artifact={searchArtifact}
              data-search-selected={searchArtifact === selectedArtifact || undefined}
              className="flow-root">
              {info}
            </div>
          ) : info}
          {group.type !== "prompt_suggestion" && turnChangesCard}
          {group.type !== "prompt_suggestion" && (sessionBarForThis ? (
            <SessionTimeBar
              sideChatParentId={editableParentId}
              info={mateReply ? { ...sessionBarForThis, responseContent: mateReply.content, receivedAt: mateReply.timestamp } : sessionBarForThis}
              revealOnHover={appearance === "assistant"}
              onFork={forkHere}
            />
          ) : mateReply && <ResponseFooter content={mateReply.content} receivedAt={mateReply.timestamp} revealOnHover />)}
        </TranscriptItemScope>
      );
    },
    [
      appearance,
      showTurnChanges,
      activeRun,
      transcriptProviderId,
      eventGroups,
      onSuggestionSelect,
      isRunCompleted,
      lastSuggestionIndex,
      attachFollowUp,
      storedFollowUp,
      storedSuggestions,
      sessionTimes,
      lastSessionIndex,
      onForkRun,
      canFork,
      editableParentId,
      history?.historical,
      variant,
      onApplyPlan,
      onDismissPlan,
      onRevisePlan,
      pendingPlanApprovalId,
      isRunning,
      floatingChat,
      promptProviders,
      modelChanges,
      providerModels,
      activeCompaction,
      selectedArtifact,
      currentWorkspace,
      preparingWorktreeId,
      worktreeView,
      setWorktreeView,
      replica,
    ],
  );

  const transcriptRows = useMemo<TranscriptListRow[]>(() => turnRenderRows.map((row, rowIndex) => {
    const first = row.kind === "flat" ? row.indices[0] : row.previousSegments[0]?.[0] ?? row.lastSegment[0];
    const id = `row-${row.kind === "flat" ? "flat" : "acc"}-${eventGroups[first]?.id}`;
    const hasWelcomeMessages = appearance === "assistant" && eventGroups[first]?.events[0]?.metadata?.source === "assistant_welcome";
    return { id, groupIndex: row.kind === "flat" ? first : undefined,
      render: () => <TranscriptItemScope id={id}><div className={hasWelcomeMessages ? "space-y-4" : "group/agent-turn space-y-4"}>{row.kind === "flat"
        ? row.indices.map(renderGroupAt)
        : <AgentTurnMessagesAccordion {...row} renderGroup={renderGroupAt}
          showSearchMatch={!!selectedArtifact && row.previousSegments.some(segment => segment.some(
            index => chatSearchArtifactId(eventGroups[index]?.events[0]) === selectedArtifact,
          ))}
          isRunInProgress={isRunning && !history?.historical && !suppressLiveAccordionForStaleEvents && rowIndex === turnRenderRows.length - 1} />}{row.suggestionIndices?.map(renderGroupAt)}</div></TranscriptItemScope> };
  }), [turnRenderRows, eventGroups, renderGroupAt, isRunning, history?.historical, suppressLiveAccordionForStaleEvents, appearance, selectedArtifact]);

  const activeTool = useMemo(() => selectActiveTool(currentEvents), [currentEvents]);
  const hasStreamingResponse = useMemo(() => appearance === "assistant" ? isAssistantReplyStreaming(displayEvents) : displayEvents.some((event) =>
    event.type === "artifact" && event.metadata?.kind === "report" &&
    event.metadata.streaming === true && event.metadata.isFromSubagent !== true &&
    event.content.trim().length > 0,
  ), [displayEvents, appearance]);

  // A visible foreground reply retires older thoughts; newer thoughts still show.
  // Use the visible transcript so hidden voice-work reports cannot clear activity.
  const latestThinking = useMemo(() => {
    for (let index = displayEvents.length - 1; index >= 0; index--) {
      const event = displayEvents[index];
      if (event.metadata?.isFromSubagent || event.metadata?.parentToolCallId) continue;
      if (event.type === "artifact" && event.metadata?.kind === "report" && event.content.trim()) break;
      if (event.type === "artifact" && event.metadata?.kind === "user-prompt" && event.metadata.streaming !== true) break;
      if (event.type === "artifact" && event.metadata?.kind === "thinking" && event.content.trim()) return event.content;
      if (event.type === "log") {
        const prefix = ["[thinking] ", "[reasoning] "].find((value) => event.content.startsWith(value));
        if (prefix && event.content.slice(prefix.length).trim()) return event.content.slice(prefix.length);
      }
    }
    return undefined;
  }, [displayEvents]);

  const hasActiveImageGeneration = useMemo(
    () =>
      currentEvents.some(
        (event) =>
          event.type === "artifact" &&
          event.metadata?.kind === "image_generation",
      ),
    [currentEvents],
  );

  // The view cache restores scroll position and accordion state across tabs.

  return (
    <TranscriptViewProvider view={transcriptView}><ToolActivityPresenceProvider><Text as="div" size="sm" tone="inherit" className="group/voice-chat relative h-full flex flex-col">
      {/* Content area */}
      <div className="flex-1 min-h-0 overflow-hidden relative">
        {search.open && (
          <div ref={searchBar} role="search"
            className="absolute top-2 right-3 z-10 w-88 max-w-[calc(100%-1.5rem)] rounded-xl border border-primary-200 bg-primary-50 shadow-lg dark:border-primary-800 dark:bg-primary-950"
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                search.move(event.key === "ArrowDown" ? 1 : -1);
              }
            }}>
            <BrowserFindBar label="Find in conversation" className="border-b-0" query={search.query} maxLength={CHAT_SEARCH_QUERY_LIMIT}
              matches={search.total} activeMatchOrdinal={search.ordinal}
              status={landingError ?? search.status}
              onQueryChange={search.change} onPrevious={() => search.move(-1)} onNext={() => search.move(1)}
              onClose={() => { restoreSearchFocus.current = true; search.close(); }} />
            {(search.error || landingError) && <div className="flex items-center gap-2 border-t border-primary-200/50 px-2 py-1 text-xs dark:border-primary-800/50">
              {search.error && <span className="min-w-0 wrap-break-word">{search.error}</span>}
              <Button variant="ghost" onClick={search.retry}>Retry</Button>
            </div>}
          </div>
        )}
        {isNewRunActive && !isSubmitting && (
          <div className="h-full min-h-0 shrink-0" aria-hidden />
        )}
        {isEditorActive && !openFilePane && <EditorContent className="h-full" />}
        {isIssueActive && activeIssue && <IssueTabContent issue={activeIssue} />}
        {hasRunContent && transcriptView && (
          <div
            ref={transcriptRef}
            onScroll={onTranscriptScroll}
            style={{ overflowAnchor: "none" }}
            className={`h-full overflow-y-auto noscrollbar ${floatingChat ? "overscroll-contain" : ""} ${isRunTabActive ? "" : "hidden"}`}
          >
            {activeRun && !replica && !floatingChat && !activeRun.isReplica && !activeRun.assistantId &&
              activeRun.mode === "developer" && <ReplySelectionMenu key={activeRun.id} transcript={transcriptRef} run={activeRun} />}
            {/* The main transcript shares its gutter with the composer. Floating
                chat uses 16px sides and omits the turn rail so text stays clear. */}
            <div className={floatingChat ? "px-4" : CONTENT_COLUMN_GUTTER}>
            {/* Keep the latest message above the orb when following the tail;
                this padding scrolls away with history beneath the overlay. */}
            <div className={floatingChat ? "min-h-75-max-w-125 mx-auto space-y-4 pt-4 pb-0" : `min-h-75 ${CONTENT_COLUMN_WIDTH} space-y-4 pt-12 pb-24 group-has-data-voice-orb-overlay/voice-chat:pb-52 sm:group-has-data-voice-orb-overlay/voice-chat:pb-68`}>
              {sourceRunId && <RunHandoffSource runId={sourceRunId} />}
              {(history?.hasOlder || history?.error) && (
                <button type="button" className="block mx-auto text-secondary text-xs py-2 hover:text-primary"
                  disabled={history.loading} onClick={() => void pageHistory(history?.error ? "refresh" : "older")}>
                  {history.loading ? "Loading earlier messages…" : history.error ? "Retry loading messages" : "Load earlier messages"}
                </button>
              )}
              <TranscriptList key={transcriptKey} rows={transcriptRows} onResize={onTranscriptResize}
                tail={showSampledFollowUp
                  ? <div ref={attachFollowUp} className="empty:hidden" />
                  : undefined} />
              {!replica && activeRunFailedOnAuth && !providerSignedOut && (
                <ProviderAuthNotice
                  variant={authProvider.variant}
                  title="Authentication expired"
                  message={activeRun?.lastError}
                  onRecheck={recheckAuth}
                  isRechecking={isFetchingAccountInfo || isFetchingModels}
                />
              )}
              {isRunning && !preparingWorktree && !history?.historical && !hasActiveImageGeneration && (appearance === "assistant"
                ? (sleeping || !hasStreamingResponse) && <AssistantTypingIndicator assistant={assistant} queued={activeRun?.status === "queued"} thinkingText={latestThinking} awaitingInput={hasPendingUserInput} sleeping={sleeping} />
                : !activeCompaction && (sleeping || latestThinking || activeTool || !hasStreamingResponse) &&
                  <AsciiLoader activeTool={activeTool} thinkingText={latestThinking} sleeping={sleeping} />)}
              <div ref={eventsEndRef} />
            </div>
            </div>
          </div>
        )}
        {hasRunContent && !floatingChat && (
          <TurnRail
            markers={turnMarkers}
            onSelect={scrollToTurn}
            transcriptRef={transcriptRef}
          />
        )}
        {hasRunContent && history && (history.historical || !history.following) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-(--z-base) flex justify-center group-has-data-voice-orb-overlay/voice-chat:bottom-52 sm:group-has-data-voice-orb-overlay/voice-chat:bottom-68">
            <Button
              aria-label="Jump to latest"
              tooltip="Jump to latest"
              disabled={history.loading}
              onClick={() => void pageHistory("latest")}
              className="pointer-events-auto flex size-8 items-center justify-center rounded-full border border-primary-200 bg-primary text-primary-700 shadow-sm enabled:hover:bg-primary-100 focus-visible:ring-2 focus-visible:ring-accent/40 dark:border-primary-800 dark:bg-primary-950 dark:text-primary-200 dark:enabled:hover:bg-primary-900"
            >
              <ChevronDown className="size-5" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      {/* Anchor fades to the chat surface beneath the floating voice orb. */}
      {hasRunContent && !floatingChat && (
        <>
          <div className="absolute top-0 left-0 right-0 h-6 bg-linear-to-b from-primary to-transparent dark:from-primary-950 dark:to-transparent pointer-events-none z-(--z-base)" />
          <div className="absolute bottom-0 left-0 right-0 h-6 bg-linear-to-t from-primary to-transparent dark:from-primary-950 dark:to-transparent pointer-events-none" />
        </>
      )}
      {!floatingChat && !replica && <RealtimeVoiceBar runId={activeRun?.id} />}
    </Text></ToolActivityPresenceProvider></TranscriptViewProvider>
  );
}
