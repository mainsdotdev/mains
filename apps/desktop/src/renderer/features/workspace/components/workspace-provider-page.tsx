import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { getTransport } from "@/lib/transport";
import { useBrowserChatPublisher } from "@/hooks/use-browser-chat-publisher";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "@/components/ui";
import { Document, Picture } from "@/components/ui/icons";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { assistantHref } from "@/features/assistants/lib/assistant-navigation";
import { atlasPageHref } from "@mains/contracts/atlas";
import { isElectron } from "@/lib/platform";
import ComposerProviderList from "./composer-provider-list";
import { supportsHandoff, type ComposerHandoff } from "../lib/run-handoff";
import { getProviderVariant, getProviderVariantById } from "@/lib/provider-variants";
import type { ProviderVariant } from "@/lib/provider-variants";
import type { RefObject } from "react";
import {
  WorkspaceEmptyState,
  WorkspaceEvents,
  WorkspaceInput,
  WorkspaceTabs,
  TerminalSection,
  WorkspaceTerminal,
  GoalSummaryBar,
  TodoSummaryBar,
} from "@/features/workspace/components";
import { AsyncQuestionDialogProvider, ComposerSlot } from "@/features/workspace/components/tools/async-question-dialog";
import { parseStructuralPlanSnapshot } from "@/features/workspace/components/todo-summary-bar";
import {
  useWorkspacePage,
  useToolApproval,
  useProviderAuthTerminal,
  PluginLogoProvider,
} from "@/features/workspace/hooks";
import { CONTENT_COLUMN_GUTTER } from "@/features/workspace/lib/content-column";
import { isFirstWorkspaceTabActive } from "@/features/workspace/lib/is-first-workspace-tab-active";
import { projectForNewChat } from "@/features/workspace/lib/run-collection-context";
import {
  useAbortRunMutation,
  useGetAccountQuery,
  useGetCollectionQuery,
  useGetProviderByIdQuery,
  useGetRunByIdQuery,
  useGetWorkspaceQuery,
} from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { rememberSentModel, setContextItemsForKey } from "@/lib/redux/slices/workspaceSlice";
import { messageSubmissionOrder } from "../lib/composer-message";
import { withoutSubmittedContext } from "../lib/composer-context";
import { transferRightPaneContext } from "@/lib/redux/slices/appSettingsSlice";
import type { ContextItem } from "@/features/workspace/lib/composer-context";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { useWorkspaceRouteTopRounding } from "@/hooks/use-workspace-route-top-rounding";
import { useBottomTerminal } from "@/hooks/use-bottom-terminal";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { useMcpAppConversation } from "../hooks/use-mcp-app-conversation";
import { useChatActions } from "../hooks/use-chat-actions";
import { useVoiceChatPresence } from "../hooks/use-voice-chat-presence";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useModeConfig } from "@/hooks/use-mode-config";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import {
  isExitPlanApproval,
  submitPlanDecision,
} from "@/features/workspace/lib/plan-approval";
import { LazyWorkspaceReview } from "./lazy-workspace-review";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import type { FloatingChatMode } from "../../../../shared/floating-chat";
import { FloatingChatOverlay } from "./floating-chat-overlay";
import type { FollowUpAnchor } from "./follow-up-suggestion";
import { ComposerSendTargetSelect } from "./composer-send-target-select";
import { ComposerQueueCard } from "./composer-run-queue";
import { ChatHeader } from "./chat-header";
import { NewConversationContextSelect } from "./new-conversation-context-select";
import { floatingChatRunStatus } from "../lib/floating-chat-run-status";
import { store } from "@/lib/redux";
import { baseApi } from "@/lib/redux/api/baseApi";
import { serializeAttachments } from "@/features/workspace/lib/run-helpers";
import { addComposerUploads } from "@/features/workspace/lib/composer-uploads";
import { deserializeBrowserChatUploads } from "@/features/workspace/lib/upload-bridge";
import type { UploadedFile } from "@/components/ui";
import { getTransientUploadsForOwner } from "@/features/workspace/hooks/use-transient-uploads";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import type { ConversationQueue } from "@/lib/redux/slices/runQueueSlice";
import { queueForBrowserChat } from "../lib/run-queue-preview";
import type { RunSettingConfig, SettingsChangeSource } from "@mains/contracts/run-settings";
import { useWorkspaceData } from "../hooks/use-workspace-data";
import { isRunTab } from "../lib/repo-utils";
import { workspaceViewKey } from "../lib/ui-context";
const ReplicaWorkspaceView = lazy(() => import("@/features/bridge/components/replica-workspace-view").then((module) => ({ default: module.ReplicaWorkspaceView })));

interface WorkspaceProviderPageProps {
  providerId: string;
  variant: ProviderVariant;
  /** Only the floating chat is mounted in the native child renderer. */
  browserChatOnly?: boolean;
}

export function WorkspaceProviderPage(props: WorkspaceProviderPageProps) {
  const { runId } = useParams<{ runId?: string }>();
  const { mode, showTabs } = useModeConfig();
  const selectedBackend = useAppSelector((state) => state.backends.activeBackendId ?? "local");
  const chatViewKey = workspaceViewKey({ backendId: selectedBackend, mode });
  const savedTab = useAppSelector(({ workspace }) => workspace.workspaceViewKey === chatViewKey
    ? workspace.activeTab
    : workspace.workspaceViews[chatViewKey]?.activeTab);
  const { currentWorkspace, loading: workspaceLoading } = useWorkspaceData(props.providerId, mode);
  const requested = runId ?? (!showTabs && savedTab && isRunTab(savedTab) ? savedTab : undefined);
  const { currentData: run, error } = useGetRunByIdQuery(requested ?? "", { skip: !requested });
  const historyOnly = props.providerId === LEGACY_COPILOT_PROVIDER_ID;
  const showReadOnlyRun = !!run && (run.isReplica || run.providerId === LEGACY_COPILOT_PROVIDER_ID) && run.mode === mode;
  const { currentData: ownerWorkspace } = useGetWorkspaceQuery(run?.workspaceId ?? "", { skip: !showReadOnlyRun || !run?.workspaceId });
  if (run?.assistantId && !run.isReplica) return <Navigate to={assistantHref(run.assistantId, run.id)} replace />;
  if (runId && run && (run.isReplica || run.providerId === LEGACY_COPILOT_PROVIDER_ID) && !showReadOnlyRun) return <Navigate to={WORKSPACE_BASE_PATH} replace />;
  if (historyOnly || showReadOnlyRun || (!requested && mode === "developer" && currentWorkspace?.isReplica)) {
    const workspace = run?.workspaceId ? ownerWorkspace ?? (currentWorkspace?.id === run.workspaceId ? currentWorkspace : null) : currentWorkspace ?? null;
    return <Suspense fallback={<div className="p-6 text-xs text-primary-500">Loading conversation…</div>}><ReplicaWorkspaceView key={`${selectedBackend}/${workspace?.id ?? run?.id}`} initialRun={showReadOnlyRun ? run : null} workspace={workspace}
      mode={mode} providerId={showReadOnlyRun ? run.providerId : props.providerId}
      variant={showReadOnlyRun ? getProviderVariantById(run.providerId)?.variant ?? props.variant : props.variant} /></Suspense>;
  }
  // Ownership must resolve before mounting any composer/provider controller.
  if ((requested && run === undefined && !error) || (!requested && mode === "developer" && workspaceLoading)) return <div className="flex h-full items-center justify-center"><span className="text-xs text-primary-500">Loading conversation…</span></div>;
  return <InteractiveWorkspaceProviderPage {...props} />;
}

function WorkspaceTerminalDock({ workspace }: {
  workspace: { id: string; name: string; rootPath: string };
}) {
  const { isOpen, close } = useBottomTerminal();
  return <WorkspaceTerminal workspaceId={workspace.id} workspaceName={workspace.name}
    rootPath={workspace.rootPath} isOpen={isOpen} onHide={close} />;
}

function InteractiveWorkspaceProviderPage({
  providerId: pageProviderId,
  variant: pageVariant,
  browserChatOnly = false,
}: WorkspaceProviderPageProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const browserPanel = useBrowserPanel();
  const ws = useWorkspacePage(pageProviderId, browserChatOnly, browserPanel.providerSpaceIds);
  const providerId = ws.contextParts.providerId ?? pageProviderId;
  const variant = providerId === pageProviderId ? pageVariant : getProviderVariantById(providerId)?.variant ?? pageVariant;
  // Per-variant page behavior comes straight from the descriptor table —
  // no props to forget or default divergently. Per-mode shape comes from its
  // sibling table the same way.
  const {
    planExit: planExitConfig,
    enableForkRun,
    enableSuggestions,
    supportsStoredSuggestionActions,
    supportsFollowUpSuggestions,
    label: providerLabel,
  } = getProviderVariant(variant);
  const modeConfig = useModeConfig();
  const selectedCollectionId = useAppSelector(
    (state) => state.workspace.selectedCollectionId,
  );
  const onboardingCompleted = useAppSelector(
    (state) => state.appSettings.onboardingCompleted,
  );
  const { data: account } = useGetAccountQuery();
  const showProjectContext =
    modeConfig.mode !== "developer" && selectedCollectionId !== null;
  const { data: selectedCollection } = useGetCollectionQuery(
    {
      id: selectedCollectionId ?? "",
      accountId: account?.id ?? "",
    },
    { skip: !account || !showProjectContext },
  );
  const newChatProject = projectForNewChat(
    modeConfig.mode,
    selectedCollectionId,
    selectedCollection,
  );
  const { toggleChatPin } = useChatActions();
  const changeConversationSettings = ws.setConversationSettings;
  const mcpPanel = useMcpAppPanel();
  const openMcpAppTool = mcpPanel?.openTool;
  useMcpAppConversation(ws);
  const { activeSpace } = useActiveSpace();
  const [abortRun] = useAbortRunMutation();
  const { currentData: providerData } = useGetProviderByIdQuery(providerId);
  useEffect(() => {
    if (browserChatOnly && providerData) {
      void window.api.browserChat.postAction({ type: "providerChanged", providerId });
    }
  }, [browserChatOnly, providerData, providerId]);
  const openHtmlAppPreview = browserPanel.openHtmlAppPreview;
  const reviewActive = ws.activeTab === "review" && !!ws.currentWorkspace && modeConfig.showChangesTab;
  const reviewVisible = reviewActive && !browserPanel.isExpanded && !mcpPanel?.isExpanded;
  const [expandedReviewWorkspace, setExpandedReviewWorkspace] = useState<string | null>(null);
  const reviewExpanded = reviewVisible && expandedReviewWorkspace === ws.currentWorkspace?.id;
  const [reviewChatVisible, setReviewChatVisible] = useState(true);
  const [reviewChatMode, setReviewChatMode] = useState<FloatingChatMode>("input");
  const [reviewChatHost, setReviewChatHost] = useState<HTMLDivElement | null>(null);
  useSuppressBrowserView(reviewActive && reviewExpanded);
  const wasReviewActive = useRef(false);
  useEffect(() => {
    const entering = reviewActive && !wasReviewActive.current;
    wasReviewActive.current = reviewActive;
    if (!entering) return;
    // Review needs the main surface when an existing preview was expanded.
    if (reviewActive && browserPanel.isExpanded) browserPanel.toggleExpanded();
    if (reviewActive && mcpPanel?.isExpanded) mcpPanel.toggleExpanded();
  }, [reviewActive, browserPanel, mcpPanel]);
  const showReviewChat = useCallback(() => { setReviewChatVisible(true); setReviewChatMode("input"); }, []);
  const setChatDirectories = ws.setAdditionalDirectories;
  const submitChatSnapshot = ws.handleQueueSnapshot;
  const chatRunQueue = ws.runQueue;
  const chatComposerRunId = ws.composerRun?.id;
  const browserDirectoryKey = JSON.stringify(browserPanel.composerDirectories);
  useLayoutEffect(() => {
    if (browserChatOnly && browserDirectoryKey) setChatDirectories(JSON.parse(browserDirectoryKey) as string[]);
  }, [browserChatOnly, browserDirectoryKey, setChatDirectories]);
  const {
    isExpanded: browserExpanded,
    chatVisible: browserChatVisible,
    setChatMode: setBrowserChatMode,
    nativeOverlay,
    ownerKey: browserOwnerKey,
    chatMode: browserChatMode,
  } = browserPanel;
  const {
    activeTab: chatActiveTab,
    goal: chatDraft,
    selectedModel: chatSelectedModel,
    contextItems: chatContextItems,
    setGoal: setChatDraft,
    handleModelChange: changeChatModel,
    handleDraftSpaceChange: changeDraftSpace,
    handleHandoff: changeRunProvider,
    handleSelectRunTab: selectChatRunTab,
    handleExecute: executeChat,
    setUploadedFiles: setChatUploads,
  } = ws;
  const wasBrowserExpandedRef = useRef(false);
  const uploadRevisionRef = useRef(0);
  const browserQueueSubmitRef = useRef(false);
  const [browserQueueSubmitting, setBrowserQueueSubmitting] = useState(false);
  const composerQueue = ws.runQueue?.queue;
  const [queueSnapshot, setQueueSnapshot] = useState<{ source: ConversationQueue; display: ConversationQueue } | null>(null);

  useEffect(() => {
    if (browserChatOnly || !nativeOverlay || !browserExpanded || !composerQueue) return;
    let active = true;
    void queueForBrowserChat(composerQueue, getTransientUploadsForOwner).then((display) => {
      if (active) setQueueSnapshot({ source: composerQueue, display });
    });
    return () => { active = false; };
  }, [browserChatOnly, nativeOverlay, browserExpanded, composerQueue]);

  // The primary renderer owns the selected run, draft, and presentation mode.
  // The child window runs the same workspace UI against the same backend, with
  // these small UI-only values kept in step through local Electron IPC.
  const browserChatContext = useMemo(() => {
    if (browserChatOnly || !nativeOverlay || !browserExpanded ||
      !activeSpace || activeSpace.providerId !== providerId) return null;
    return {
      route: location.pathname,
      activeTab: chatActiveTab,
      activeSpace,
      providerSpaceIds: ws.providerSpaces?.map((space) => space.id),
      providerId,
      ownerKey: browserOwnerKey,
      mode: browserChatMode,
      draft: chatDraft,
      selectedModel: chatSelectedModel,
      conversationSettings: ws.conversationSettingsReady ? ws.conversationSettings : undefined,
      additionalDirectories: ws.additionalDirectories,
      selectedCollectionId,
      contextItems: chatContextItems,
      runQueue: queueSnapshot && queueSnapshot.source === composerQueue ? queueSnapshot.display : composerQueue,
      draftRevision: composerQueue?.draftRevision,
    };
  }, [
    browserChatOnly, nativeOverlay, browserExpanded,
    browserOwnerKey, browserChatMode, location.pathname,
    chatActiveTab, chatDraft, chatSelectedModel, chatContextItems,
    activeSpace, providerId, ws.providerSpaces, selectedCollectionId, composerQueue, queueSnapshot, ws.additionalDirectories, ws.conversationSettings, ws.conversationSettingsReady,
  ]);
  useBrowserChatPublisher(browserChatContext, ws.uploadedFiles);

  useEffect(() => {
    if (browserChatOnly || !nativeOverlay) return;
    return window.api.browserChat.onAction((action) => {
      // A submission can finish after the browser was collapsed. Its run and
      // composer updates still belong to the parent; only presentation needs
      // an expanded browser.
      if (!browserExpanded && (action.type === "mode" || action.type === "pagePointerDown")) return;
      switch (action.type) {
        case "queueReorder":
          if (action.ownerKey === browserOwnerKey) chatRunQueue?.onReorder(action.orderedIds);
          break;
        case "queueSubmit":
          if (action.ownerKey === browserOwnerKey) {
            submitChatSnapshot({
              text: action.draft, contextItems: action.items as ContextItem[],
              files: deserializeBrowserChatUploads(action.uploads), model: action.model,
              conversationSettings: action.conversationSettings,
              additionalDirectories: action.additionalDirectories, editingId: action.editingId,
            });
          }
          break;
        case "queueAction":
          if (action.ownerKey !== browserOwnerKey) break;
          if (action.action === "steer" && action.id) chatRunQueue?.onSteer(action.id);
          if (action.action === "edit" && action.id) chatRunQueue?.onEdit(action.id);
          if (action.action === "remove" && action.id) chatRunQueue?.onRemove(action.id);
          if (action.action === "cancelEdit") chatRunQueue?.onCancelEdit();
          if (action.action === "resume") chatRunQueue?.onResume();
          if (action.action === "queueMode") chatRunQueue?.onModeChange("queue");
          if (action.action === "steerMode") chatRunQueue?.onModeChange("steer");
          if (action.action === "stop" && chatComposerRunId) void abortRun(chatComposerRunId);
          break;
        case "pagePointerDown":
          if (browserChatMode === "details") setBrowserChatMode("input");
          break;
        case "mode":
          setBrowserChatMode(action.mode);
          break;
        case "draft":
          if (action.ownerKey === browserOwnerKey) setChatDraft(action.draft);
          break;
        case "openProviderSettings":
          if (action.ownerKey === browserOwnerKey) navigate(`/settings?section=${variant}`);
          break;
        case "composerSpace":
          if (action.ownerKey === browserOwnerKey && action.providerId === providerId) {
            if (chatComposerRunId) void changeRunProvider(action.spaceId);
            else changeDraftSpace(action.spaceId);
          }
          break;
        case "model":
          if (action.providerId === providerId && (!action.ownerKey || action.ownerKey === browserOwnerKey)) void changeChatModel(action.model, action.source);
          break;
        case "conversationSettings":
          if (action.ownerKey === browserOwnerKey) void changeConversationSettings(action.settings, action.source);
          break;
        case "directories":
          if (action.ownerKey === browserOwnerKey) setChatDirectories(action.directories);
          break;
        case "selectRun":
          if (action.ownerKey !== browserOwnerKey) break;
          if (action.submitted) {
            const { targetSpaceId, settings, order } = action.submitted;
            const sentProvider = targetSpaceId
              ? ws.providerSpaces.find((space) => space.id === targetSpaceId)?.providerId
              : providerId;
            if (sentProvider) dispatch(rememberSentModel({
              backendId, providerId: sentProvider, spaceId: targetSpaceId ?? ws.contextParts.spaceId, settings, order,
            }));
          }
          dispatch(transferRightPaneContext({
            fromKey: action.ownerKey,
            toKey: runOwnerKey(store.getState().backends.activeBackendId ?? "local", action.runId),
          }));
          selectChatRunTab(action.runId);
          if (!modeConfig.showTabs) navigate(`/code/runs/${action.runId}`);
          break;
        case "openAtlasPage":
          if (action.ownerKey === browserOwnerKey) void navigate(atlasPageHref(action.pageId));
          break;
        case "openMcpApp":
          if (action.ownerKey === browserOwnerKey && action.result.runId === chatComposerRunId) {
            openMcpAppTool?.(action.result, action.automatic);
          }
          break;
        case "openHtmlApp":
          if (action.ownerKey === browserOwnerKey && action.app.runId === chatComposerRunId) {
            void openHtmlAppPreview?.(action.app).catch((error) =>
              toast.error(error instanceof Error ? error.message : "Could not preview the app."));
          }
          break;
        case "contextItems":
          if (action.ownerKey === browserOwnerKey) {
            dispatch(setContextItemsForKey({ key: action.ownerKey, items: action.items as ContextItem[] }));
          }
          break;
        case "contextSubmitted": {
          // An accepted send owns its original composer even after navigation.
          // Consume that snapshot rather than replacing newer parent context.
          const state = store.getState().workspace;
          const items = state.composerContextKey === action.ownerKey
            ? state.contextItems : state.contextItemsByKey[action.ownerKey] ?? [];
          dispatch(setContextItemsForKey({ key: action.ownerKey,
            items: withoutSubmittedContext(items, action.items as ContextItem[]) }));
          break;
        }
        case "providerChanged":
          if (action.providerId === providerId) {
            dispatch(baseApi.util.invalidateTags([{ type: "Providers", id: providerId }]));
          }
          break;
        case "uploads":
          if (action.ownerKey === browserOwnerKey) {
            setChatUploads(deserializeBrowserChatUploads(action.uploads));
          }
          break;
      }
    });
  }, [
    browserChatOnly, nativeOverlay, browserExpanded, browserChatMode,
    browserOwnerKey, setBrowserChatMode, modeConfig.showTabs,
    navigate, variant, providerId, backendId, ws.contextParts.spaceId, ws.providerSpaces, setChatDraft, changeChatModel, changeDraftSpace, changeRunProvider, selectChatRunTab,
    setChatUploads, dispatch, openMcpAppTool, openHtmlAppPreview, chatComposerRunId, chatRunQueue, submitChatSnapshot, setChatDirectories, abortRun, changeConversationSettings,
  ]);
  useLayoutEffect(() => {
    const enteringExpandedBrowser = browserExpanded && !wasBrowserExpandedRef.current;
    wasBrowserExpandedRef.current = browserExpanded;
    if (!browserChatOnly && enteringExpandedBrowser && browserChatVisible && ws.activeRunId) {
      setBrowserChatMode("details");
    }
  }, [browserChatOnly, browserExpanded, browserChatVisible, setBrowserChatMode, ws.activeRunId]);
  const authTerminal = useProviderAuthTerminal();
  const activeAuthTerminal =
    authTerminal.session?.providerId === providerId
      ? authTerminal.session
      : null;
  const showWorkspaceTerminal =
    !!ws.currentWorkspace && modeConfig.showTerminal;

  const { pendingApprovals, respond: respondToolApproval } = useToolApproval(
    ws.runs,
  );

  const useCenteredPromptLayout =
    (ws.showEmptyState && onboardingCompleted) || ws.showNewRunTab;

  const currentApproval = ws.activeRunId
    ? pendingApprovals.find((approval) => approval.runId === ws.activeRunId)
    : undefined;
  const currentPlanApproval = isExitPlanApproval(currentApproval)
    ? currentApproval
    : undefined;
  const blockingApproval = currentPlanApproval ? undefined : currentApproval;
  const currentStructuralPlan = useMemo(() => {
    const activeTurn = ws.currentTurns.find(
      (turn) => turn.status === "active",
    );
    return parseStructuralPlanSnapshot(
      activeTurn?.metadata?.codexPlan,
    );
  }, [ws.currentTurns]);

  const handleStop = useCallback(() => {
    if (browserChatOnly && ws.runQueue) {
      void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: "stop" });
      return;
    }
    // On the editor tab there's no active run tab — stop the composer's
    // target run instead (the one whose running state the input reflects).
    const stopId = ws.activeRunId ?? ws.composerRun?.id;
    if (stopId) {
      abortRun(stopId);
    }
  }, [ws.activeRunId, ws.composerRun?.id, abortRun, browserChatOnly, ws.runQueue, browserOwnerKey]);

  const handleSuggestionSelect = useCallback(
    (suggestion: string) => {
      ws.setGoal(suggestion);
      ws.setAutoExecute(true);
    },
    [ws],
  );

  const planTransport = getTransport();
  const planAccountId = account?.id;
  const decideCurrentPlan = useCallback(async (toolCallId: number, decision: "apply" | "dismiss") => {
    const runId = ws.activeRunId ?? ws.composerRun?.id;
    if (!runId || !planAccountId) throw new Error("Open the plan's conversation before deciding it.");
    return submitPlanDecision({ runId, accountId: planAccountId, toolCallId, decision,
      approvalRequestId: currentPlanApproval?.requestId, approvalToken: currentPlanApproval?.approvalToken }, async () => {
      if (decision !== "apply" || !planExitConfig) return;
      const current = ws.conversationSettings.config as Record<string, unknown>;
      if (current[planExitConfig.key] === planExitConfig.planValue && !await ws.handleSettingsConfigChange({ [planExitConfig.key]: planExitConfig.nextValue })) {
        throw new Error("Could not save the plan execution settings. Retry.");
      }
    }, planTransport);
  }, [ws, planAccountId, currentPlanApproval, planExitConfig, planTransport]);
  const handleApplyPlan = useCallback((toolCallId: number) => decideCurrentPlan(toolCallId, "apply"), [decideCurrentPlan]);
  const handleDismissPlan = useCallback((toolCallId: number) => decideCurrentPlan(toolCallId, "dismiss"), [decideCurrentPlan]);

  const tabBar = useMemo(
    () =>
      // Project chat navigation keeps one conversation tab without a create action.
      !modeConfig.showTabs || (!ws.useProjectChats && (ws.showEmptyState || ws.isEmptyStatePending)) ? null : (
        <WorkspaceTabs
          variant={variant}
          runs={ws.tabRuns}
          conversationPresentation={ws.useProjectChats ? "single" : "tabs"}
          onArchiveRun={ws.useProjectChats ? ws.handleArchiveRun : undefined}
          activeTab={ws.activeTab}
          hasSelectedFile={!!ws.selectedFile}
          fileName={ws.selectedFile?.name}
          issueTabs={ws.openIssueTabs}
          signalTabs={ws.openSignalTabs}
          noteTabs={ws.openNoteTabs}
          reviewTabOpen={ws.reviewTabOpen}
          onSelectReviewTab={ws.handleSelectReviewTab}
          onCloseReviewTab={ws.handleCloseReviewTab}
          onSelectEditorTab={ws.handleSelectEditorTab}
          onSelectRunTab={ws.handleSelectRunTab}
          onCloseTab={ws.handleCloseTab}
          onToggleRunPin={toggleChatPin}
          onRenameRun={ws.handleRenameRun}
          onNewRun={ws.handleNewRun}
          onSelectIssueTab={ws.handleSelectIssueTab}
          onCloseIssueTab={ws.handleCloseIssueTab}
          onSelectSignalTab={ws.handleSelectSignalTab}
          onCloseSignalTab={ws.handleCloseSignalTab}
          onSelectNoteTab={ws.handleSelectNoteTab}
          onCloseNoteTab={ws.handleCloseNoteTab}
          onCloseEditorTab={ws.handleCloseEditorTab}
          showNewRunTab={ws.showNewRunTab}
          onSelectNewRunTab={ws.handleSelectNewRunTab}
          onCloseNewRunTab={ws.handleCloseNewRunTab}
        />
      ),
    [
      variant,
      modeConfig.showTabs,
      ws.showEmptyState,
      ws.isEmptyStatePending,
      ws.tabRuns,
      ws.useProjectChats,
      ws.handleArchiveRun,
      ws.activeTab,
      ws.selectedFile,
      ws.openIssueTabs,
      ws.openSignalTabs,
      ws.openNoteTabs,
      ws.reviewTabOpen,
      ws.handleSelectReviewTab,
      ws.handleCloseReviewTab,
      ws.handleSelectEditorTab,
      ws.handleSelectRunTab,
      ws.handleCloseTab,
      toggleChatPin,
      ws.handleRenameRun,
      ws.handleNewRun,
      ws.handleSelectIssueTab,
      ws.handleCloseIssueTab,
      ws.handleSelectSignalTab,
      ws.handleCloseSignalTab,
      ws.handleSelectNoteTab,
      ws.handleCloseNoteTab,
      ws.handleCloseEditorTab,
      ws.showNewRunTab,
      ws.handleSelectNewRunTab,
      ws.handleCloseNewRunTab,
    ],
  );

  const isFirstTabActive = isFirstWorkspaceTabActive({
    selectedFile: ws.selectedFile,
    activeTab: ws.activeTab,
    openIssueTabs: ws.openIssueTabs,
    openSignalTabs: ws.openSignalTabs,
    openNoteTabs: ws.openNoteTabs,
    reviewTabOpen: ws.reviewTabOpen,
    runs: ws.tabRuns,
    pinnedRunsFirst: !ws.useProjectChats,
    showNewRunTab: ws.showNewRunTab,
  });

  const mainHeader = useMemo(
    () => modeConfig.showTabs
      ? tabBar
      : !ws.showEmptyState && !ws.isEmptyStatePending && ws.activeRunId
        ? <ChatHeader runId={ws.activeRunId} fallbackRun={ws.activeRun} variant={variant} />
        : null,
    [modeConfig.showTabs, tabBar, ws.showEmptyState, ws.isEmptyStatePending, ws.activeRunId, ws.activeRun, variant],
  );

  // Keep the full workspace strip until its run list is known, even when a
  // saved file/new-run tab already makes the destination non-empty.
  const headerPending = ws.isEmptyStatePending || (modeConfig.showTabs && !ws.runsLoaded);
  // An expanded browser owns the surface edge; workspace tabs must not square it.
  useSetMainHeader(
    mainHeader,
    !!mainHeader && !reviewExpanded && !browserPanel.isExpanded && (!modeConfig.showTabs || isFirstTabActive),
    headerPending,
  );

  const routeTopRounding = useWorkspaceRouteTopRounding();
  const floatingPanel = reviewVisible ? {
    isExpanded: true, chatVisible: reviewChatVisible, chatMode: reviewChatMode,
    chatHost: reviewChatHost, setChatMode: setReviewChatMode, nativeOverlay: false,
  } : mcpPanel?.isExpanded && mcpPanel.ownerKey === ws.ownerKey ? { ...mcpPanel, nativeOverlay: false   } : browserPanel;
  const historyOnly = providerId === LEGACY_COPILOT_PROVIDER_ID;
  const dockedComposer = !historyOnly && !floatingPanel.isExpanded && onboardingCompleted && !ws.showEmptyState && !ws.showNewRunTab && !ws.isEmptyStatePending;
  const dockedApproval = !floatingPanel.isExpanded && !!ws.activeRunId && !currentPlanApproval && !ws.showEmptyState && !ws.showNewRunTab;
  useVoiceChatPresence(!browserChatOnly && !floatingPanel.isExpanded && !useCenteredPromptLayout
    && !ws.showEmptyState && !ws.isEmptyStatePending
    ? ws.activeRun?.id ?? null : null);
  const browserSelectedRun = reviewActive ? ws.composerRun ?? null : ws.activeRun?.id === ws.activeRunId
    ? ws.activeRun
    : null;
  const [browserStatusNowMs, setBrowserStatusNowMs] = useState(() => Date.now());
  const browserStatusClockActive = floatingPanel.isExpanded &&
    (browserChatOnly || !floatingPanel.nativeOverlay) &&
    floatingPanel.chatMode === "input" &&
    browserSelectedRun?.status === "running";
  useEffect(() => {
    if (!browserStatusClockActive) return;
    const timer = window.setInterval(() => setBrowserStatusNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [browserStatusClockActive]);
  const handleBrowserDraftChange = useCallback((draft: string) => {
    setChatDraft(draft);
    if (browserChatOnly) {
      void window.api.browserChat.postAction({
        type: "draft", ownerKey: browserOwnerKey, draft,
      });
    }
  }, [browserChatOnly, browserOwnerKey, setChatDraft]);
  const handleBrowserModelChange = useCallback((model: string, source?: SettingsChangeSource) => {
    if (!ws.conversationSettingsReady) return;
    changeChatModel(model, source);
    if (browserChatOnly) {
      void window.api.browserChat.postAction({ type: "model", providerId, ownerKey: browserOwnerKey, model, source });
    }
  }, [browserChatOnly, browserOwnerKey, providerId, changeChatModel, ws.conversationSettingsReady]);
  const handleBrowserSettingsChange = useCallback((patch: RunSettingConfig, source?: SettingsChangeSource) => {
    if (!ws.conversationSettingsReady) return false;
    const current = store.getState().workspace.conversationSettingsByKey[browserOwnerKey] ?? ws.conversationSettings;
    const next = { ...current, config: { ...current.config, ...patch } };
    if (browserChatOnly) {
      void ws.setConversationSettings(next, source);
      void window.api.browserChat.postAction({ type: "conversationSettings", ownerKey: browserOwnerKey, settings: next, source });
      return;
    }
    return ws.handleSettingsConfigChange(patch, source);
  }, [browserChatOnly, browserOwnerKey, ws]);
  const handleBrowserUploadsChange = useCallback((files: UploadedFile[]) => {
    setChatUploads(files);
    if (!browserChatOnly) return;
    const revision = ++uploadRevisionRef.current;
    void serializeAttachments(files).then((uploads) => {
      if (revision === uploadRevisionRef.current) {
        void window.api.browserChat.postAction({
          type: "uploads", ownerKey: browserOwnerKey, uploads,
        });
      }
    }).catch(() => { /* The file remains in the child composer for retry. */ });
  }, [browserChatOnly, browserOwnerKey, setChatUploads]);
  const handleBrowserDirectoriesChange = useCallback((directories: string[]) => {
    setChatDirectories(directories);
    if (browserChatOnly) void window.api.browserChat.postAction({ type: "directories", ownerKey: browserOwnerKey, directories });
  }, [browserChatOnly, browserOwnerKey, setChatDirectories]);
  const handleBrowserSubmit = useCallback(async (message?: string, options?: { handoff: ComposerHandoff }) => {
    if (ws.providerInactive && !options?.handoff) return;
    if (browserChatOnly && ws.runQueue && (ws.composerRun?.status === "running" || ws.composerRun?.status === "queued" || ws.runQueue.queue?.messages.length)) {
      if (options?.handoff || browserQueueSubmitRef.current) return;
      browserQueueSubmitRef.current = true;
      setBrowserQueueSubmitting(true);
      const state = store.getState().workspace;
      const draft = message ?? state.draftTextByKey[browserOwnerKey] ?? "";
      const items = state.composerContextKey === browserOwnerKey ? state.contextItems : state.contextItemsByKey[browserOwnerKey] ?? [];
      const files = getTransientUploadsForOwner(browserOwnerKey);
      const editingId = ws.runQueue.queue?.editingId;
      try {
        const uploads = await serializeAttachments(files);
        const result = await window.api.browserChat.postAction({
          type: "queueSubmit", ownerKey: browserOwnerKey, draft, items, uploads, editingId,
          model: chatSelectedModel, additionalDirectories: ws.additionalDirectories,
          conversationSettings: ws.conversationSettings,
        });
        if (result.success && !editingId) {
          // Parent enqueues the frozen snapshot without replacing newer typing.
          const current = store.getState().workspace;
          if (message === undefined && (current.draftTextByKey[browserOwnerKey] ?? "") === draft) handleBrowserDraftChange("");
          const currentItems = current.composerContextKey === browserOwnerKey ? current.contextItems : current.contextItemsByKey[browserOwnerKey] ?? [];
          dispatch(setContextItemsForKey({ key: browserOwnerKey, items: withoutSubmittedContext(currentItems, items) }));
          void window.api.browserChat.postAction({ type: "contextSubmitted", ownerKey: browserOwnerKey, items });
          if (getTransientUploadsForOwner(browserOwnerKey) === files) handleBrowserUploadsChange([]);
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The message could not be queued.");
      } finally {
        browserQueueSubmitRef.current = false;
        setBrowserQueueSubmitting(false);
      }
      return;
    }
    const before = store.getState().workspace;
    const submittedContext = before.composerContextKey === browserOwnerKey
      ? before.contextItems : before.contextItemsByKey[browserOwnerKey] ?? [];
    const order = messageSubmissionOrder();
    const submittedRunId = await executeChat(message, options);
    if (!browserChatOnly) return;
    if (submittedRunId && submittedContext.length) {
      // The child clears its own composer, but the parent is the authoritative
      // context publisher. Leaving its old snapshot would reattach annotations.
      void window.api.browserChat.postAction({ type: "contextSubmitted", ownerKey: browserOwnerKey, items: submittedContext });
    }
    const currentDraft = store.getState().workspace.draftTextByKey[browserOwnerKey] ?? "";
    void window.api.browserChat.postAction({
      type: "draft", ownerKey: browserOwnerKey, draft: currentDraft,
    });
    const remainingUploads = getTransientUploadsForOwner(browserOwnerKey);
    void serializeAttachments(remainingUploads).then((uploads) => {
      void window.api.browserChat.postAction({
        type: "uploads", ownerKey: browserOwnerKey, uploads,
      });
    }).catch(() => { /* The existing parent copy remains available. */ });
    // Parent context echoes can change the child's tab while execute awaits
    // IPC. Report the operation's result instead of inspecting that UI state.
    if (submittedRunId) {
      const submitted = options?.handoff
        ? { settings: store.getState().workspace.conversationSettingsByKey[browserOwnerKey], order, targetSpaceId: options.handoff.targetSpaceId }
        : { settings: ws.conversationSettings, order };
      void window.api.browserChat.postAction({
        type: "selectRun", ownerKey: browserOwnerKey, runId: submittedRunId, submitted,
      });
    }
  }, [browserChatOnly, browserOwnerKey, executeChat, ws.runQueue, ws.composerRun?.status,
    ws.additionalDirectories, ws.conversationSettings, ws.providerInactive, chatSelectedModel, handleBrowserDraftChange, handleBrowserUploadsChange, dispatch]);
  const handleBrowserComposerHeight = useCallback((height: number) => {
    if (browserChatOnly) {
      void window.api.browserChat.postAction({ type: "composerHeight", height });
    }
  }, [browserChatOnly]);
  const browserRunQueue = browserChatOnly && ws.runQueue ? {
    ...ws.runQueue,
    onSteer: (id: string) => { void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: "steer", id }); },
    onEdit: (id: string) => { void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: "edit", id }); },
    onRemove: (id: string) => { void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: "remove", id }); },
    onCancelEdit: () => { void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: "cancelEdit" }); },
    onResume: () => { void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: "resume" }); },
    onModeChange: (mode: "queue" | "steer") => { void window.api.browserChat.postAction({ type: "queueAction", ownerKey: browserOwnerKey, action: mode === "queue" ? "queueMode" : "steerMode" }); },
    onReorder: (orderedIds: string[]) => { void window.api.browserChat.postAction({ type: "queueReorder", ownerKey: browserOwnerKey, orderedIds }); },
  } : ws.runQueue;
  const [isChatFileDragOver, setIsChatFileDragOver] = useState(false);
  const [followUpAnchor, setFollowUpAnchor] = useState<FollowUpAnchor | null>(null);
  const canShowFollowUp = isElectron && ws.composerRun?.id === ws.activeTab && !ws.history.historical && !currentPlanApproval;
  const followUpTurn = canShowFollowUp && supportsFollowUpSuggestions
    ? ws.currentTurns.at(-1) : undefined;
  const onFollowUpAnchorChange = canShowFollowUp && (supportsStoredSuggestionActions || followUpTurn)
    ? setFollowUpAnchor : undefined;
  const chatFileDragDepth = useRef(0);
  const chatDropEnabled = !reviewVisible && !floatingPanel.isExpanded && !ws.isEmptyStatePending &&
    (useCenteredPromptLayout || (!!ws.activeRunId && ws.activeTab === ws.activeRunId));
  const targetRun = ws.composerRun;
  const choices = ws.providerSpaces ?? [];
  const providerDisabled = ws.isLoading || ws.handoffDisabled || targetRun?.status === "running" || targetRun?.status === "queued";
  const canSwitch = choices.length > 0 && (!targetRun || supportsHandoff(targetRun));
  const handoffTargets = ws.providerInactive && targetRun && canSwitch
    ? { spaces: choices, disabled: providerDisabled } : undefined;
  const renderProviders = !ws.providerInactive && canSwitch
    ? () => (
      <ComposerProviderList spaces={choices} activeSpaceId={ws.contextParts.spaceId}
        disabled={providerDisabled}
        handoff={!!targetRun}
        onSpaceChange={(spaceId) => {
          if (spaceId === ws.contextParts.spaceId) return;
          if (browserChatOnly) {
            void window.api.browserChat.postAction({ type: "composerSpace", ownerKey: browserOwnerKey, providerId, spaceId });
          } else if (targetRun) {
            void changeRunProvider(spaceId);
          } else {
            changeDraftSpace(spaceId);
          }
        }} />
    ) : undefined;
  const browserComposer = !historyOnly && (browserChatOnly || !floatingPanel.nativeOverlay) && onboardingCompleted && !ws.isEmptyStatePending ? (
    <WorkspaceInput
      providerInactive={ws.providerInactive}
      handoffTargets={handoffTargets}
      onOpenProviderSettings={browserChatOnly ? () => {
        void window.api.browserChat.postAction({ type: "openProviderSettings", ownerKey: browserOwnerKey });
      } : undefined}
      renderProviders={renderProviders}
      runQueue={browserRunQueue}
      goal={ws.goal}
      onGoalChange={handleBrowserDraftChange}
      onSubmit={handleBrowserSubmit}
      isLoading={ws.isLoading || browserQueueSubmitting}
      activeRun={ws.composerRun}
      followUpTurn={followUpTurn}
      followUpAnchor={followUpAnchor}
      canResume={ws.canResume ?? false}
      providerId={providerId}
      selectedModel={ws.selectedModel}
      onModelChange={handleBrowserModelChange}
      settingsConfig={ws.conversationSettings.config}
      settingsReady={ws.conversationSettingsReady}
      onSettingsConfigChange={handleBrowserSettingsChange}
      workspacePath={ws.currentWorkspace?.rootPath}
      projectId={ws.currentWorkspace?.projectId ?? undefined}
      uploadedFiles={ws.uploadedFiles}
      onUploadedFilesChange={handleBrowserUploadsChange}
      additionalDirectories={ws.additionalDirectories}
      onAdditionalDirectoriesChange={handleBrowserDirectoriesChange}
      onStop={handleStop}
      isNewRunTabActive={false}
      layout="floating"
      floatingChatMode={floatingPanel.chatMode}
      floatingStatusPlaceholder={floatingPanel.chatMode === "input"
        ? floatingChatRunStatus(ws.currentEvents, browserSelectedRun, browserStatusNowMs)
        : null}
      floatingAutoFocus={floatingPanel.chatMode === "details"}
      onFloatingFocus={() => floatingPanel.setChatMode("details")}
    />
  ) : null;

  const browserChat = floatingPanel.isExpanded && floatingPanel.chatVisible && floatingPanel.chatHost &&
    (browserChatOnly || !floatingPanel.nativeOverlay)
    ? createPortal(
        <FloatingChatOverlay
          title={browserSelectedRun?.title?.trim() || browserSelectedRun?.goal?.trim() || "New chat"}
          titleControl={reviewActive && ws.sendTarget
            ? <ComposerSendTargetSelect key={floatingPanel.chatMode} target={ws.sendTarget} onChange={ws.handleSendTargetChange} variant="title" />
            : undefined}
          iconTooltip={browserSelectedRun?.title?.trim() || "New run"}
          activity={browserSelectedRun?.status === "running" || browserSelectedRun?.status === "queued"
            ? browserSelectedRun.status : null}
          mode={floatingPanel.chatMode}
          onShowDetails={() => floatingPanel.setChatMode("details")}
          onMinimize={() => floatingPanel.setChatMode("icon")}
          onComposerHeightChange={browserChatOnly ? handleBrowserComposerHeight : undefined}
          beforeComposer={browserRunQueue && (
            <div className="shrink-0 px-3">
              <ComposerQueueCard
                controls={browserRunQueue}
                isRunning={ws.composerRun?.status === "running" || ws.composerRun?.status === "queued"}
                surfaceClassName="border-primary-950/8 dark:border-primary/10"
              />
            </div>
          )}
          composer={
            <ComposerSlot
              request={blockingApproval}
              onRespond={respondToolApproval}
              variant={variant}
              maxHeight="40dvh"
              blocked={!!currentPlanApproval}
              dialogClassName="px-3 pb-1"
            >
              {browserComposer}
            </ComposerSlot>
          }
        >
          {(browserSelectedRun || ws.isSubmitting) && (
            <>
              <div className="min-h-0 flex-1 overflow-hidden">
                <WorkspaceEvents
                  runs={ws.runs}
                  activeTab={reviewActive && browserSelectedRun ? browserSelectedRun.id : ws.activeTab}
                  currentEvents={ws.currentEvents}
                  isSubmitting={ws.isSubmitting}
                  currentWorkspace={ws.currentWorkspace}
                  eventsEndRef={ws.eventsEndRef as RefObject<HTMLDivElement>}
            history={ws.history}
                  issueTabs={ws.openIssueTabs}
                  signalTabs={ws.openSignalTabs}
                  turns={ws.currentTurns}
                  variant={variant}
                  onForkRun={enableForkRun ? ws.handleForkRun : undefined}
                  onSuggestionSelect={enableSuggestions ? handleSuggestionSelect : undefined}
                  onFollowUpAnchorChange={browserComposer && floatingPanel.chatMode === "details" ? onFollowUpAnchorChange : undefined}
                  onApplyPlan={handleApplyPlan}
                  onDismissPlan={handleDismissPlan}
                  hasPendingPlanApproval={!!currentPlanApproval}
                  floatingChat
                />
              </div>
              {ws.currentWorkspace && !ws.showEmptyState && !ws.showNewRunTab && (
                <div className="shrink-0 px-3">
                  <GoalSummaryBar
                    providerId={providerId}
                    runId={browserSelectedRun?.id}
                    isRunning={browserSelectedRun?.status === "running"}
                    enabled={getProviderVariant(variant).supportsGoalMode}
                    rootPath={ws.currentWorkspace.rootPath}
                  />
                </div>
              )}
            </>
          )}
        </FloatingChatOverlay>,
        floatingPanel.chatHost,
      )
    : null;

  if (browserChatOnly) {
    return <PluginLogoProvider providerId={providerId}>
      <AsyncQuestionDialogProvider ownerKey={runOwnerKey(backendId, ws.activeRunId ?? "new")}
        runId={ws.activeRunId} runStatus={browserSelectedRun?.status} turns={ws.currentTurns}
        events={ws.currentEvents ?? []} historical={ws.history?.historical}>
        {browserChat}
      </AsyncQuestionDialogProvider>
    </PluginLogoProvider>;
  }

  return (
    <PluginLogoProvider providerId={providerId}>
    <AsyncQuestionDialogProvider ownerKey={runOwnerKey(backendId, ws.activeRunId ?? "new")}
      runId={ws.activeRunId} runStatus={ws.activeRun?.status} turns={ws.currentTurns}
      events={ws.currentEvents ?? []} historical={ws.history?.historical}>
    {browserChat}
    {/* `relative` anchors the absolutely-positioned TodoSummaryBar toast so it
        centers over this content column (not the whole window — the embedded
        browser panel is a native view layered above the renderer). */}
    <div
      data-workspace-route=""
      className={`relative flex flex-col h-full ${routeTopRounding} overflow-hidden overscroll-none`}
    >
      {/* Separate painted panes leave the translucent shell visible between chat and terminal. */}
      <div
        className="relative flex min-h-0 flex-1 flex-col rounded-b-2xl bg-primary dark:bg-primary-950"
        onDragEnter={chatDropEnabled ? (event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          chatFileDragDepth.current += 1;
          if (chatFileDragDepth.current === 1) setIsChatFileDragOver(true);
        } : undefined}
        onDragLeave={chatDropEnabled ? () => {
          chatFileDragDepth.current = Math.max(0, chatFileDragDepth.current - 1);
          if (chatFileDragDepth.current === 0) setIsChatFileDragOver(false);
        } : undefined}
        onDragOver={chatDropEnabled ? (event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        } : undefined}
        onDropCapture={chatDropEnabled ? () => {
          chatFileDragDepth.current = 0;
          setIsChatFileDragOver(false);
        } : undefined}
        onDrop={chatDropEnabled ? (event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          addComposerUploads(event.dataTransfer.files, ws.uploadedFiles, ws.setUploadedFiles);
        } : undefined}
      >
      {chatDropEnabled && isChatFileDragOver && (
        <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center rounded-b-2xl bg-primary-50/85 px-6 text-center text-primary-950 dark:bg-primary-950/85 dark:text-white" role="status">
          <div className="relative mb-5 h-16 w-22" aria-hidden="true">
            <div className="absolute left-2 top-2 flex size-11 -rotate-12 items-center justify-center rounded-xl bg-accent text-primary shadow-lg">
              <Picture className="size-6" />
            </div>
            <div className="absolute right-2 top-0 flex size-11 rotate-12 items-center justify-center rounded-xl bg-primary-800 text-primary shadow-lg">
              <Document className="size-6" />
            </div>
          </div>
          <span className="text-xl font-semibold">Add files</span>
          <span className="mt-2 text-sm text-primary-700 dark:text-primary-200">Drop a file here to attach it to the conversation</span>
        </div>
      )}
      {/* `content-inset` on the transcript and composer, but not on the
          terminal below them: the session box only covers the top-right of the
          content, so the terminal keeps the full width. */}
      <div className="content-inset flex-1 overflow-hidden noscrollbar min-h-0">
        {reviewVisible && ws.currentWorkspace ? (
          <LazyWorkspaceReview key={ws.currentWorkspace.id}
            workspaceId={ws.currentWorkspace.id} rootPath={ws.currentWorkspace.rootPath}
            isExpanded={reviewExpanded} onToggleExpanded={() => setExpandedReviewWorkspace(reviewExpanded ? null : ws.currentWorkspace!.id)}
            chatVisible={reviewChatVisible} onToggleChat={() => setReviewChatVisible(!reviewChatVisible)}
            setChatHost={setReviewChatHost} onCommentAdded={showReviewChat} />
        ) : floatingPanel.isExpanded ? null : useCenteredPromptLayout ? (
          <div
            className={`flex h-full min-h-0 flex-col items-center justify-center-safe gap-4 overflow-y-auto overscroll-none py-10 noscrollbar ${CONTENT_COLUMN_GUTTER}`}
          >
            <WorkspaceEmptyState />
            <div className="w-full flex flex-col items-center gap-2">
              <div className="mx-auto w-full max-w-210 ">
                <NewConversationContextSelect
                  workspace={ws.currentWorkspace}
                  project={newChatProject}
                  onChange={ws.handleNewConversationContextChange}
                  disabled={ws.isLoading}
                />
              </div>
              <WorkspaceInput
                providerInactive={ws.providerInactive}
                handoffTargets={handoffTargets}
                renderProviders={renderProviders}
                runQueue={ws.runQueue}
                goal={ws.goal}
                onGoalChange={ws.setGoal}
                onSubmit={ws.handleExecute}
                onCreateVoiceConversation={ws.handleCreateVoiceConversation}
                isLoading={ws.isLoading}
                activeRun={ws.activeRun}
                canResume={ws.canResume ?? false}
                providerId={providerId}
                selectedModel={ws.selectedModel}
                onModelChange={ws.handleModelChange}
                settingsConfig={ws.conversationSettings.config}
                settingsReady={ws.conversationSettingsReady}
                onSettingsConfigChange={ws.handleSettingsConfigChange}
                workspacePath={ws.currentWorkspace?.rootPath}
                projectId={ws.currentWorkspace?.projectId ?? undefined}
                uploadedFiles={ws.uploadedFiles}
                onUploadedFilesChange={ws.setUploadedFiles}
                additionalDirectories={ws.additionalDirectories}
                onAdditionalDirectoriesChange={ws.setAdditionalDirectories}
                onStop={handleStop}
                isNewRunTabActive={ws.showNewRunTab}
                layout="centered"
                providerNoticeClassName="mb-0"
              />
            </div>
          </div>
        ) : ws.showEmptyState || ws.isEmptyStatePending ? null : (
          <WorkspaceEvents
            runs={ws.runs}
            activeTab={ws.activeTab}
            currentEvents={ws.currentEvents}
            isSubmitting={ws.isSubmitting}
            currentWorkspace={ws.currentWorkspace}
            eventsEndRef={ws.eventsEndRef as RefObject<HTMLDivElement>}
            history={ws.history}
            issueTabs={ws.openIssueTabs}
            signalTabs={ws.openSignalTabs}
            turns={ws.currentTurns}
            variant={variant}
            onForkRun={enableForkRun ? ws.handleForkRun : undefined}
            onSuggestionSelect={
              enableSuggestions ? handleSuggestionSelect : undefined
            }
            onFollowUpAnchorChange={dockedComposer ? onFollowUpAnchorChange : undefined}
            onApplyPlan={handleApplyPlan}
            onDismissPlan={handleDismissPlan}
            hasPendingPlanApproval={!!currentPlanApproval}
          />
        )}
      </div>

      {/* The card sits in the composer slot, under the same gutter as the
          input. An inline transcript dialog left a gap on short runs and
          scrolled away on long ones. */}

      {/* Two boxes, not one: `content-inset` sets `padding-right` and wins the
          cascade over a `px-*` on the same element, so sharing them zeroes the
          composer's right gutter whenever no session box is docked — the column
          then hangs off the right edge while the left keeps its padding. */}
      <div className="content-inset">
      <div className={CONTENT_COLUMN_GUTTER}>
      {/* Renders as a fixed toast-style pill at the top of the viewport (it
          positions itself; mounting here only controls gating). Shown only
          while the active run is running, so it disappears on completion.
          Gated on the run's status (which stays "running" for the whole run)
          rather than `isLoading` (which only tracks the brief start/continue
          IPC call, making the bar flash and vanish mid-run). */}
      {floatingPanel.isExpanded || ws.showEmptyState || ws.showNewRunTab || ws.activeRun?.status !== "running" ? null : (
        <TodoSummaryBar
          events={ws.currentEvents}
          structuralPlan={currentStructuralPlan}
          variant={variant}
        />
      )}

      {!floatingPanel.isExpanded && ws.currentWorkspace && !ws.showEmptyState && !ws.showNewRunTab && (
        <GoalSummaryBar
          providerId={providerId}
          runId={ws.activeRun?.id}
          isRunning={ws.activeRun?.status === "running"}
          enabled={getProviderVariant(variant).supportsGoalMode}
          rootPath={ws.currentWorkspace.rootPath}
        />
      )}

      {(dockedComposer || dockedApproval) && (
        <ComposerSlot
          request={blockingApproval}
          onRespond={respondToolApproval}
          variant={variant}
          blocked={!dockedApproval}
        >
          {dockedComposer ? (
            <WorkspaceInput
              providerInactive={ws.providerInactive}
              handoffTargets={handoffTargets}
              renderProviders={renderProviders}
              runQueue={ws.runQueue}
              goal={ws.goal}
              onGoalChange={ws.setGoal}
              onSubmit={ws.handleExecute}
              onCreateVoiceConversation={ws.handleCreateVoiceConversation}
              isLoading={ws.isLoading}
              activeRun={ws.composerRun}
              followUpTurn={followUpTurn}
              followUpAnchor={followUpAnchor}
              canResume={ws.canResume ?? false}
              providerId={providerId}
              selectedModel={ws.selectedModel}
              onModelChange={ws.handleModelChange}
              settingsConfig={ws.conversationSettings.config}
              settingsReady={ws.conversationSettingsReady}
              onSettingsConfigChange={ws.handleSettingsConfigChange}
              sendTarget={ws.sendTarget}
              onSendTargetChange={ws.handleSendTargetChange}
              workspacePath={ws.currentWorkspace?.rootPath}
              projectId={ws.currentWorkspace?.projectId ?? undefined}
              uploadedFiles={ws.uploadedFiles}
              onUploadedFilesChange={ws.setUploadedFiles}
              additionalDirectories={ws.additionalDirectories}
              onAdditionalDirectoriesChange={ws.setAdditionalDirectories}
              onStop={handleStop}
              isNewRunTabActive={ws.showNewRunTab}
            />
          ) : null}
        </ComposerSlot>
      )}
      </div>
      </div>
      </div>

      {activeAuthTerminal ? (
        <TerminalSection
          id={`auth-${activeAuthTerminal.id}`}
          isOpen
          title={`Sign in to ${providerLabel}`}
          pendingCommand={activeAuthTerminal.pendingCommand}
          onPendingCommandSent={authTerminal.markCommandSent}
          onClose={authTerminal.close}
        />
      ) : showWorkspaceTerminal && <WorkspaceTerminalDock workspace={ws.currentWorkspace!} />}
    </div>
    </AsyncQuestionDialogProvider>
    </PluginLogoProvider>
  );
}
