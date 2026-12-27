import type { ChatWorktreeSource } from "@mains/contracts/workspace-intake";
import { isProviderId } from "@mains/contracts/provider-ids";
import { conversationSettingsFrom } from "@mains/contracts/run-settings";
import { composerProviderSpaces, handoffRun, type ComposerHandoff } from "../lib/run-handoff";
import { resolveRunSpaceTarget } from "../lib/background-runs";
import { moveDraftAttachments } from "../lib/move-draft-attachments";
import { useComposerRunQueue, type QueueMessageSnapshot } from "./use-composer-run-queue";
import { composerAnnotationPrompt, hasComposerMessage, messageSubmissionOrder } from "../lib/composer-message";
import { runMessageQueue } from "../lib/run-message-queue";
import { useState, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { toast } from "@/components/ui";
import { OpenWorkspaceEditorPaneContext, OpenWorkspaceReviewPaneContext } from "@/components/layout/split/context";
import { createPath, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAppNavigation } from "@/hooks/use-app-navigation";
import { useAppSelector, useAppDispatch } from "@/lib/redux/hooks";
import {
  transferConversationSettings,
  forgetWorkspaceChatDraft,
  setPrimaryChatDraft,
  setConversationSettings as setRunConversationSettings,
  setActiveTab,
  setChatWorktree,
  setPendingRunId,
  setReviewRunId,
  activateWorkspaceView,
  setComposerContextKey,
  setComposerRunSpace,
  setDraftText,
  setRunDirectoryDraft,
  rememberSentModel,
  setContextItemsForKey,
  clearPendingReviewTarget,
  openNewRunTab,
  closeRunTab,
  setSelectedCollectionId,
} from "@/lib/redux/slices/workspaceSlice";
import { setQueuedMessageEditDirectories } from "@/lib/redux/slices/runQueueSlice";
import { isRunTab, isNewRunTab, isReviewTab } from "@/features/workspace/lib/repo-utils";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useComposerContext } from "./use-composer-context";
import { useTransientUploads, getTransientUploadsForOwner, moveTransientUploadsToOwner } from "./use-transient-uploads";
import { createUploadSubmission } from "../lib/document-lifecycle";
import { composerOwnerKey, workspaceViewKey, type NewConversationContext } from "../lib/ui-context";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { useActiveSpace } from "@/hooks/use-active-space";
import { getProviderVariantById } from "@/lib/provider-variants";
import { activateSpace } from "@/lib/redux/api/appSettingsApi";
import { setRightPaneContextKey } from "@/lib/redux/slices/appSettingsSlice";
import { transferRightPaneContext } from "@/lib/redux/pane-actions";
import { useWorkspaceData } from "./use-workspace-data";
import { useWorkspaceRuns } from "./use-workspace-runs";
import { useFileContentLoader } from "./use-file-content-loader";
import { useTabHandlers } from "./use-tab-handlers";
import { serializeAttachments } from "@/features/workspace/lib/run-helpers";
import { collectionIdForVisibleRun } from "@/features/workspace/lib/run-collection-context";
import { store } from "@/lib/redux";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { withoutSubmittedContext } from "../lib/composer-context";
import type { McpAppMessageOptions } from "../lib/mcp-app-context";
import { providerSettingsKey } from "../../../../shared/ui-state-keys";
import { useConversationSettings } from "./use-conversation-settings";
import { useRealtimeVoice } from "./use-realtime-voice";
import type { WorkspaceChatPane } from "@/components/layout/split/layout";
import { useSentPrompts } from "./use-sent-prompts";
import { useSubmittedPrompts } from "./use-submitted-prompts";

const EMPTY_DIRECTORIES: string[] = [];

async function moveDraftBrowserTabs(fromKey: string, toKey: string) {
  try {
    const result = await window.api?.browser?.reassignTabs?.(fromKey, toKey);
    if (result?.success === false) console.error("Could not move the draft's browser tabs", result.error);
  } catch (error) {
    console.error("Could not move the draft's browser tabs", error);
  }
}

interface WorkspaceChatSelection {
  pane: WorkspaceChatPane;
  selectRun(runId: string): void;
  selectSpace(spaceId: string): void;
  isCurrent(accountId?: string): boolean;
  onDraftBusy?(busy: boolean): void;
}

export function useWorkspacePage(pageProviderId: string, mirrorOnly = false, mirroredSpaceIds?: string[],
  companion?: WorkspaceChatSelection) {
  const pane = companion?.pane;
  const localSelection = !!pane;
  const selectCompanionRun = companion?.selectRun;
  const selectCompanionSpace = companion?.selectSpace;
  const companionIsCurrent = companion?.isCurrent;
  const onDraftBusy = companion?.onDraftBusy;
  const dispatch = useAppDispatch();
  const openSplit = useContext(OpenWorkspaceEditorPaneContext);
  const openSplitReview = useContext(OpenWorkspaceReviewPaneContext);
  const voice = useRealtimeVoice();
  const mcpPanel = useMcpAppPanel();
  const attachAppRun = localSelection ? undefined : mcpPanel?.attachRun;
  const appContext = localSelection ? undefined : mcpPanel?.appContext;
  const sendingRef = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { restore, remember } = useAppNavigation();
  const params = useParams<{ runId?: string }>();
  const routeRunId = pane ? pane.runId : params.runId;

  const activeTab = useAppSelector(
    (state) => pane ? pane.runId ?? "new-run" : state.workspace.activeTab,
  );
  const openRunIds = useAppSelector((state) => state.workspace.openRunIds);
  const selectedFile = useAppSelector(
    (state) => localSelection ? null : state.workspace.selectedFile,
  );
  const { reviewTabOpen, reviewRunId } = useAppSelector((state) => state.workspace);
  // The companion can reuse run operations without claiming the route's
  // active view, composer context, provider profile or preview owner.
  const activeViewKey = useAppSelector((state) => localSelection ? undefined : state.workspace.workspaceViewKey);
  const workspaceViewNeedsDefaultRun = useAppSelector(
    (state) => state.workspace.workspaceViewNeedsDefaultRun,
  );
  const openIssueTabs = useAppSelector(
    (state) => state.workspace.openIssueTabs,
  );
  const pendingReviewTarget = useAppSelector(
    (state) => state.workspace.pendingReviewTarget,
  );
  const previousNonEditorTab = useAppSelector(
    (state) => state.workspace.previousNonEditorTab,
  );
  const pendingRunId = useAppSelector(
    (state) => state.workspace.pendingRunId,
  );
  const selectedCollectionId = useAppSelector(
    (state) => state.workspace.selectedCollectionId,
  );
  const { mode, showTabs } = useModeConfig();
  const { activeSpaceId, draftSpace, spaces = [], allSpaces = [] } = useActiveSpace();
  const draftProviderId = draftSpace?.providerId ?? pageProviderId;
  const backendId = useAppSelector((state) => state.backends.activeBackendId);

  const [sessionResumable, setCanResume] = useState(false);
  const [autoExecute, setAutoExecute] = useState(false);
  const autoExecuteConsumed = useRef(false);
  const [composeTargetOverride, setComposeTargetOverride] = useState<{
    tab: string;
    workspace: string | undefined;
    value: string | "new";
  } | null>(null);

  const { workspaceId, selectedWorkspace, currentWorkspace, workspaces, providers = [], loadingProviders } =
    useWorkspaceData(draftProviderId, mode, pane?.workspaceId);
  const switchableWorkspaceIds = useMemo(
    () => (!localSelection && mode === "developer" ? workspaces.filter((w) => !w.isReplica).map((w) => w.id) : []),
    [localSelection, mode, workspaces],
  );

  const viewKey = workspaceViewKey({ backendId, mode, workspaceId });
  useLayoutEffect(() => {
    if (!localSelection) dispatch(activateWorkspaceView({ key: viewKey, workspaceId: workspaceId ?? null, backendId, providerId: pageProviderId }));
  }, [viewKey, workspaceId, backendId, pageProviderId, dispatch, localSelection]);

  // Tab-less modes restore their selected chat by id when returning Home.
  const visibleRunId = routeRunId ?? (
    !showTabs && activeViewKey === viewKey && isRunTab(activeTab)
      ? activeTab
      : undefined
  );

  const trackWorkspace = !localSelection && !mirrorOnly && showTabs && !routeRunId && !!workspaceId;
  const restoredTab = trackWorkspace && restore?.workspaceId === workspaceId ? restore.tab : undefined;
  const visitTab = useCallback((tab: string) => {
    if (!trackWorkspace || !remember || activeTab === tab) return;
    navigate(createPath(location), { state: location.state });
  }, [activeTab, location, navigate, remember, trackWorkspace]);
  const showSubmittedRun = useCallback((runId: string) => {
    if (mode !== "developer") navigate(`/code/runs/${runId}`);
    else if (trackWorkspace) remember?.({ workspaceId, tab: runId }, { submitted: true });
  }, [mode, navigate, trackWorkspace, remember, workspaceId]);
  const contextualRunId = isReviewTab(activeTab) ? reviewRunId : previousNonEditorTab;
  const chatTabRunId = isNewRunTab(activeTab) ? null
    : isRunTab(activeTab) ? activeTab
    : contextualRunId && isRunTab(contextualRunId) && openRunIds.includes(contextualRunId)
      ? contextualRunId
      : openRunIds.at(-1) ?? null;

  // The project chat sidebar owns conversation switching. Keep one chat tab
  // alongside the workspace's file/review tabs, without removing its history.
  useLayoutEffect(() => {
    if (!showTabs || mirrorOnly || activeViewKey !== viewKey) return;
    for (const runId of openRunIds) {
      if (runId !== chatTabRunId) dispatch(closeRunTab(runId));
    }
  }, [showTabs, mirrorOnly, activeViewKey, viewKey, openRunIds, chatTabRunId, dispatch]);

  const {
    runs,
    runsLoaded,
    activeRunId: selectedRunId,
    currentEvents,
    isTranscriptLoading,
    currentTurns,
    runTurns,
    isRunDetailsLoaded,
    loadRunDetails,
    isLoading,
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
    setRuns,
  } = useWorkspaceRuns(
    localSelection ? undefined : workspaceId,
    undefined, // The workspace list includes every provider in this mode.
    mode,
    visibleRunId,
    switchableWorkspaceIds,
    { selection: localSelection ? "local" : undefined, routedWorkspaceId: pane?.workspaceId, sideChatParentId: pane?.sideChatParentId,
      operationIsCurrent: companionIsCurrent, retainedRunIds: [...openRunIds, ...(showTabs && chatTabRunId ? [chatTabRunId] : []),
      ...(pendingRunId ? [pendingRunId] : []), ...(restoredTab && isRunTab(restoredTab) ? [restoredTab] : [])] },
  );

  const tabRuns = useMemo(() => {
    if (showTabs) return runs.filter((run) => run.id === chatTabRunId);
    const pinned = runs.filter((run) => run.pinnedAt != null);
    if (!pinned.length) return runs;
    pinned.sort((a, b) => new Date(b.pinnedAt ?? 0).getTime() - new Date(a.pinnedAt ?? 0).getTime());
    return [...pinned, ...runs.filter((run) => run.pinnedAt == null)];
  }, [showTabs, runs, chatTabRunId]);

  // The tab is authoritative. The run hook can still retain the previous
  // selection while a New Run tab is visible or a synced run is loading.
  const activeRun = isRunTab(activeTab)
    ? runs.find((run) => run.id === activeTab)
    : undefined;

  // Resolve the conversation that owns the composer and browser. An editor
  // opened from a run stays with that run unless the target pill chooses new.
  const overrideValue =
    composeTargetOverride &&
    composeTargetOverride.tab === activeTab &&
    composeTargetOverride.workspace === workspaceId
      ? composeTargetOverride.value
      : null;
  const isRetargetable = (activeTab === "editor" || isReviewTab(activeTab)) && runs.length > 0;
  const fallbackTargetRunId =
    previousNonEditorTab &&
    isRunTab(previousNonEditorTab) &&
    runs.some((r) => r.id === previousNonEditorTab)
      ? previousNonEditorTab
      : null;
  const composeTargetRunId = isRunTab(activeTab)
    ? activeTab
    : isReviewTab(activeTab)
      ? runs.some((run) => run.id === reviewRunId) ? reviewRunId : null
    : !isRetargetable || overrideValue === "new"
      ? null
      : overrideValue && runs.some((r) => r.id === overrideValue)
        ? overrideValue
        : fallbackTargetRunId;
  const composeTargetRun = composeTargetRunId
    ? runs.find((r) => r.id === composeTargetRunId)
    : undefined;
  const providerId = composeTargetRun?.providerId ?? draftProviderId;
  const composerSpace = composeTargetRun
    ? resolveRunSpaceTarget(composeTargetRun, spaces, draftSpace?.id ?? activeSpaceId, allSpaces)
    : draftSpace;
  const spaceId = composerSpace?.id ?? composeTargetRun?.spaceId ?? activeSpaceId;
  const primaryDraft = useAppSelector(({ workspace }) => !localSelection && activeViewKey === viewKey &&
    isNewRunTab(activeTab) ? workspace.primaryChatDraftByView?.[viewKey] : undefined);
  const draftId = pane?.id ?? primaryDraft?.id;
  const contextParts = useMemo(() => ({
    backendId, spaceId, providerId, mode, workspaceId,
    collectionId: localSelection || primaryDraft ? null : selectedCollectionId, draftId,
  }), [backendId, spaceId, providerId, mode, workspaceId, localSelection, primaryDraft, selectedCollectionId, draftId]);
  const ownerKey = composerOwnerKey(contextParts, composeTargetRunId);
  const codeDraft = mode === "developer" && !composeTargetRunId && !localSelection && !mirrorOnly;
  const chatWorktree = useAppSelector(({ workspace }) => codeDraft ? workspace.chatWorktreeByDraft[ownerKey] : undefined);
  const changeChatWorktree = useCallback((source: ChatWorktreeSource | null) => {
    if (!sendingRef.current) dispatch(setChatWorktree({ key: ownerKey, source }));
  }, [ownerKey, dispatch]);
  const launchWorkspace = useMemo(() => chatWorktree ? {
    source: chatWorktree,
    accountId: currentWorkspace?.accountId ?? "",
    rootPath: currentWorkspace?.rootPath ?? "",
  } : selectedWorkspace, [chatWorktree, currentWorkspace, selectedWorkspace]);
  const launchedContext = useMemo(() => chatWorktree
    ? { ...contextParts, workspaceId: chatWorktree.operationId }
    : contextParts, [contextParts, chatWorktree]);
  const { items: contextItems, clear: clearContext } = useComposerContext(localSelection ? ownerKey : undefined);

  // Keep the exact run profile in the shell. Only selectable, locally owned
  // profiles can become the default for the next conversation.
  const hasRun = !!composeTargetRun;
  useLayoutEffect(() => {
    if (mirrorOnly || !hasRun || activeViewKey !== viewKey || !isProviderId(providerId)) return;
    dispatch(setComposerRunSpace({ backendId, spaceId, providerId, mode }));
    return () => { dispatch(setComposerRunSpace(null)); };
  }, [dispatch, mirrorOnly, hasRun, activeViewKey, viewKey, backendId, spaceId, providerId, mode]);
  // Preserve the run's own profile even if it was turned off. Only the
  // destinations, and the ability to send, depend on current availability.
  const providerSpaces = useMemo(() => {
    // The floating renderer may still have the previous archive flags cached.
    if (mirrorOnly && mirroredSpaceIds) return allSpaces.filter((space) => mirroredSpaceIds.includes(space.id));
    return composerProviderSpaces(spaces, providers, mode, spaceId, hasRun ? providerId : undefined);
  }, [mirrorOnly, mirroredSpaceIds, allSpaces, spaces, providers, mode, spaceId, hasRun, providerId]);
  const available = providerSpaces.some((space) => space.providerId === providerId && space.id === spaceId);
  const selectable = available && !composeTargetRun?.isReplica;
  const providerInactive = !available && !composeTargetRun?.isReplica && (!loadingProviders || !!composerSpace?.isArchived);
  const sideChat = !!(pane?.sideChatParentId || composeTargetRun?.sideChatParentId);
  const conversation = useConversationSettings({
    isolated: sideChat,
    backendId, providerId, ownerKey, runId: composeTargetRunId, run: composeTargetRun, mirrorOnly, providerInactive,
    draftModel: draftSpace?.model, keepDraftSettings: !!draftId,
    latestModel: composeTargetRunId
      ? runTurns[composeTargetRunId]?.slice().reverse().find((turn) => turn.model)?.model : undefined,
    loadingRun: !!composeTargetRunId && !isRunDetailsLoaded(composeTargetRunId),
  });
  useEffect(() => {
    if (composeTargetRunId && composeTargetRun && !conversation.ready) void loadRunDetails(composeTargetRunId);
  }, [composeTargetRunId, composeTargetRun, conversation.ready, loadRunDetails]);
  const handingOff = useAppSelector((state) => !!state.workspace.pendingRunHandoffs[ownerKey]);
  const conversationSettingsReady = conversation.ready && !loadingProviders && !handingOff;
  const readyToSend = conversationSettingsReady && !providerInactive;
  const conversationSettings = conversation.settings;
  const saveDraftSettingsToRun = conversation.saveDraftSettingsToRun;
  const beginSettingsIntent = conversation.beginSettingsIntent;
  const rememberSettings = conversation.rememberSettings;
  // A new conversation requested from an existing run has no fresh composer
  // in which to reset these toggles. Explicit choices in a new draft survive.
  const newRunSettings = useMemo(() => composeTargetRunId
    ? { ...conversationSettings, config: { ...conversationSettings.config, goalMode: false, planMode: false } }
    : conversationSettings, [composeTargetRunId, conversationSettings]);
  const selectedModel = conversationSettings.model;
  const handleModelChange = conversation.changeModel;
  const goal = useAppSelector((state) => state.workspace.draftTextByKey[ownerKey] ?? "");
  const setGoal = useCallback((text: string) => {
    dispatch(setDraftText({ key: ownerKey, text }));
  }, [dispatch, ownerKey]);
  const [uploadedFiles, setUploadedFiles] = useTransientUploads(ownerKey);
  const [directoryDrafts, setDirectoryDrafts] = useState<Record<string, string[]>>({});
  const savedDirectoryDraft = useAppSelector((state) => state.workspace.runDirectoryDrafts[ownerKey]);
  const editingDirectories = useAppSelector((state) => state.runQueue?.byOwner[ownerKey]?.editingAdditionalDirectories);
  const directoryDraft = mirrorOnly || (!composeTargetRunId && !draftId)
    ? directoryDrafts[ownerKey]
    : editingDirectories ?? savedDirectoryDraft;
  const storedDirectories = composeTargetRun?.configSnapshot?.additionalDirectories;
  const additionalDirectories = useMemo(() => directoryDraft ??
    (Array.isArray(storedDirectories)
      ? storedDirectories.filter((value): value is string => typeof value === "string")
      : EMPTY_DIRECTORIES), [directoryDraft, storedDirectories]);
  const runAdditionalDirectories = getProviderVariantById(providerId)?.supportsAdditionalDirectories
    ? additionalDirectories
    : undefined;
  const setAdditionalDirectories = useCallback((directories: string[]) => {
    if (mirrorOnly || (!composeTargetRunId && !draftId)) {
      setDirectoryDrafts((current) => ({ ...current, [ownerKey]: directories }));
    } else if (store.getState().runQueue?.byOwner[ownerKey]?.editingId) {
      dispatch(setQueuedMessageEditDirectories({ ownerKey, directories }));
    } else {
      dispatch(setRunDirectoryDraft({ key: ownerKey, directories }));
    }
  }, [dispatch, mirrorOnly, composeTargetRunId, draftId, ownerKey]);

  const supportsTurnSteer = getProviderVariantById(providerId)?.supportsTurnSteer ?? false;
  const runQueue = useComposerRunQueue({
    enabled: supportsTurnSteer, ownerKey, backendId, run: composeTargetRun,
    selectedModel, additionalDirectories, setModel: handleModelChange,
    conversationSettings, setSettings: conversation.changeSettings,
  });
  const handleQueueSnapshot = (snapshot: QueueMessageSnapshot) => {
    if (!readyToSend) return false;
    const text = snapshot.text.trim() || composerAnnotationPrompt(snapshot.contextItems);
    if (!hasComposerMessage(text, snapshot.files.length, snapshot.contextItems)) return false;
    return runQueue.submitSnapshot({ ...snapshot, text,
      contextItems: [...snapshot.contextItems, ...(snapshot.editingId ? [] : appContext?.(ownerKey) ?? [])],
    });
  };

  // Apply the last send once on entering a draft. Browsing chats changes the
  // active Space, and an explicit choice inside this draft must still stick.
  const openedDraft = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (mirrorOnly || activeViewKey !== viewKey ||
        (pendingRunId && pendingRunId !== composeTargetRunId) ||
        (routeRunId && routeRunId !== composeTargetRunId)) return;
    if (composeTargetRunId) {
      openedDraft.current = null;
      if (hasRun && selectable) void dispatch(activateSpace(spaceId));
      return;
    }
    const newChat = isNewRunTab(activeTab);
    const emptyWorkspace = activeTab === "editor" && runsLoaded && !runs.length && !selectedFile;
    if (primaryDraft || openedDraft.current === viewKey || loadingProviders ||
        (!newChat && !emptyWorkspace && overrideValue !== "new" && !isReviewTab(activeTab))) return;
    const workspace = store.getState().workspace;
    const recent = workspace.recentSentModelsByBackend[backendId ?? "local"] ?? [];
    const latest = recent[0];
    // An enabled Code-only provider still leaves Work/Chat on the active
    // profile. If it was turned off, try the last available send instead.
    const latestEnabled = latest && providers.some((provider) => provider.id === latest.providerId) &&
      spaces.some((space) => space.providerId === latest.providerId);
    const sent = latestEnabled ? latest : recent.find((item) =>
      providerSpaces.some((space) => space.providerId === item.providerId));
    const preferred = sent && resolveRunSpaceTarget(sent, providerSpaces, spaceId);
    const destination = preferred ?? (!selectable ? providerSpaces[0] : undefined);
    if (destination && destination.id !== spaceId) {
      void dispatch(activateSpace(destination.id));
      return;
    }
    if (preferred && !conversation.ready) return;
    openedDraft.current = viewKey;
    if (preferred && sent) {
      const remembered = workspace.lastRunSettingsByProvider[providerSettingsKey(backendId, providerId)];
      const settings = { model: sent.model, config: {
        ...(remembered ?? conversationSettings).config, ...sent.effort, goalMode: false, planMode: false,
      } };
      dispatch(setRunConversationSettings({ key: ownerKey, settings }));
    }
    if (selectable && newChat) void dispatch(activateSpace(spaceId));
  }, [mirrorOnly, activeViewKey, viewKey, pendingRunId, routeRunId, composeTargetRunId, hasRun, selectable, spaceId,
    loadingProviders, activeTab, runsLoaded, runs.length, selectedFile, overrideValue, backendId, providerSpaces, spaces, providers,
    conversation.ready, conversationSettings, providerId, ownerKey, dispatch, primaryDraft]);
  const handleHandoff = useCallback(async (targetSpaceId: string) => {
    if (mirrorOnly || providerInactive || sendingRef.current || !composeTargetRun || targetSpaceId === spaceId ||
        !providerSpaces.some((space) => space.id === targetSpaceId)) return;
    const updated = await dispatch(handoffRun(composeTargetRun, targetSpaceId));
    if (updated) setRuns((current) => current.map((run) => run.id === updated.id ? updated : run));
  }, [mirrorOnly, providerInactive, composeTargetRun, spaceId, providerSpaces, dispatch, setRuns]);

  const handleDraftSpaceChange = useCallback((nextId: string) => {
    const next = providerSpaces.find((space) => space.id === nextId);
    if (mirrorOnly || composeTargetRunId || sendingRef.current || nextId === spaceId ||
        !next) return;
    const nextParts = { ...contextParts, spaceId: next.id, providerId: next.providerId };
    const nextKey = composerOwnerKey(nextParts, null);
    const state = store.getState().workspace;
    if (!selectCompanionSpace && state.composerContextKey !== ownerKey) return;
    const text = state.draftTextByKey[ownerKey];
    // Old installations may have two independent drafts in the same project.
    // Keep the target draft intact instead of silently replacing it.
    if (text && state.draftTextByKey[nextKey]) {
      toast.error("This agent already has a draft here. Clear the current message before switching.");
      return;
    }
    if (text) {
      dispatch(setDraftText({ key: nextKey, text }));
      dispatch(setDraftText({ key: ownerKey, text: "" }));
    }
    if (chatWorktree && nextKey !== ownerKey) {
      dispatch(setChatWorktree({ key: nextKey, source: chatWorktree }));
      dispatch(setChatWorktree({ key: ownerKey, source: null }));
    }
    dispatch(moveDraftAttachments(ownerKey, nextKey));
    if (draftId) dispatch(setRunDirectoryDraft({ key: nextKey, directories: additionalDirectories }));
    else setDirectoryDrafts((current) => ({ ...current, [nextKey]: additionalDirectories }));
    if (selectCompanionSpace) {
      selectCompanionSpace(next.id);
      return;
    }
    if (primaryDraft) dispatch(setPrimaryChatDraft({ viewKey, id: primaryDraft.id, spaceId: next.id }));
    dispatch(transferRightPaneContext({ fromKey: ownerKey, toKey: nextKey }));
    if (ownerKey !== nextKey) {
      void window.api?.browser?.reassignTabs?.(ownerKey, nextKey)
        .catch((error) => console.error("Could not move the draft's browser tabs", error));
    }
    void dispatch(activateSpace(next.id));
  }, [providerSpaces, mirrorOnly, composeTargetRunId, spaceId, contextParts, ownerKey, additionalDirectories, dispatch, selectCompanionSpace, draftId, primaryDraft, viewKey, chatWorktree]);

  const handleNewConversationContextChange = useCallback((selection: NewConversationContext) => {
    if ((mode === "developer") !== ("workspaceId" in selection)) return;
    const nextParts = { ...contextParts, ...selection };
    const nextOwnerKey = composerOwnerKey(nextParts, null);
    if (chatWorktree && ownerKey !== nextOwnerKey) dispatch(setChatWorktree({ key: ownerKey, source: null }));
    // Moving an existing draft to another project keeps its explicit choices.
    openedDraft.current = workspaceViewKey(nextParts);
    dispatch(transferConversationSettings({ fromKey: ownerKey, toKey: nextOwnerKey }));
    if (!composeTargetRunId && ownerKey !== nextOwnerKey) {
      dispatch(transferRightPaneContext({ fromKey: ownerKey, toKey: nextOwnerKey }));
      void window.api?.browser?.reassignTabs?.(ownerKey, nextOwnerKey)
        .catch(error => console.error("Could not move the draft's browser tabs", error));
    }
    dispatch(setDraftText({ key: nextOwnerKey, text: goal }));
    moveTransientUploadsToOwner(ownerKey, nextOwnerKey);
    if (draftId) dispatch(setRunDirectoryDraft({ key: nextOwnerKey, directories: additionalDirectories }));
    else setDirectoryDrafts((current) => ({ ...current, [nextOwnerKey]: additionalDirectories }));
    // Workspace navigation normally restores its selected run. Choosing here
    // instead keeps the destination's new-run composer on screen.
    dispatch(activateWorkspaceView({
      backendId,
      key: workspaceViewKey(nextParts),
      workspaceId: nextParts.workspaceId ?? null,
      providerId,
    }));
    if ("collectionId" in selection) {
      dispatch(setContextItemsForKey({ key: nextOwnerKey, items: contextItems }));
      dispatch(setSelectedCollectionId(selection.collectionId));
    }
    if (primaryDraft) dispatch(setPrimaryChatDraft({ viewKey: workspaceViewKey(nextParts), ...primaryDraft }));
    dispatch(openNewRunTab());
    navigate("workspaceId" in selection
      ? `${WORKSPACE_BASE_PATH}/${selection.workspaceId}`
      : WORKSPACE_BASE_PATH);
  }, [mode, contextParts, composeTargetRunId, dispatch, goal, ownerKey, additionalDirectories, contextItems, providerId, navigate, backendId, draftId, primaryDraft, chatWorktree]);

  useLayoutEffect(() => {
    if (activeViewKey !== viewKey) return;
    dispatch(setComposerContextKey(ownerKey));
    dispatch(setRightPaneContextKey({ ownerKey, browserExpansionKey: ownerKey }));
    return () => {
      if (mirrorOnly) return;
      const settings = store.getState().appSettings;
      if (settings.activeRightPaneContextKey !== ownerKey) return;
      if (!settings.documentViewerOpen && settings.rightPaneByContext.default !== "document") return;
      // Park this chat's document in its existing snapshot before leaving.
      // Atlas can then own its preview without replacing the chat's document.
      dispatch(setRightPaneContextKey({ ownerKey: "default", browserExpansionKey: "default" }));
    };
  }, [activeViewKey, viewKey, ownerKey, dispatch, mirrorOnly]);

  // Handle pending review target (native code review) — developer-only UI,
  // gated defensively so a stale target can't hijack the tab-less view.
  useEffect(() => {
    if (activeViewKey !== viewKey || !showTabs || !pendingReviewTarget || !workspaceId || !selectedWorkspace || !conversation.ready || loadingProviders) return;
    dispatch(clearPendingReviewTarget());
    if (!readyToSend) return;

    const run = async () => {
      const revision = beginSettingsIntent();
      const newRunId = await executeReview(selectedWorkspace, providerId, pendingReviewTarget, selectedModel, newRunSettings);
      if (newRunId) {
        rememberSettings(newRunSettings, revision);
        dispatch(setRunConversationSettings({ key: composerOwnerKey(contextParts, newRunId), settings: newRunSettings }));
        dispatch(setActiveTab(newRunId));
      }
    };
    run();
  }, [activeViewKey, viewKey, showTabs, pendingReviewTarget, workspaceId, selectedWorkspace, providerId, selectedModel, newRunSettings, conversation.ready, loadingProviders, readyToSend, beginSettingsIntent, rememberSettings, executeReview, dispatch, contextParts]);

  // A Code history entry can name a particular chat within the workspace.
  // Restore it once, after the run list has checked availability and ownership.
  const restoredKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!restoredTab) restoredKey.current = null;
    if (!trackWorkspace || activeViewKey !== viewKey || pendingRunId) return;
    if (restoredTab) {
      if (restoredKey.current === location.key) return;
      if (isRunTab(restoredTab) && !runs.some((run) => run.id === restoredTab)) return;
      restoredKey.current = location.key;
      if (activeTab !== restoredTab) dispatch(setActiveTab(restoredTab));
    } else if (isNewRunTab(activeTab) || activeRun) {
      remember?.({ workspaceId, tab: activeTab });
    } else if (runsLoaded && !runs.length) {
      remember?.({ workspaceId });
    }
  }, [trackWorkspace, activeViewKey, viewKey, pendingRunId, restoredTab, location.key,
    runs, runsLoaded, activeRun, activeTab, dispatch, remember, workspaceId]);

  useLayoutEffect(() => {
    if (activeViewKey !== viewKey || !showTabs) return; // tab-less neutral state is the new-chat screen
    if (isReviewTab(activeTab)) {
      if (composeTargetRunId && selectedRunId !== composeTargetRunId) selectTab(composeTargetRunId);
      return;
    }
    if (isRunTab(activeTab)) {
      if (selectedRunId !== activeTab) selectTab(activeTab);
      return;
    }
    if (workspaceViewNeedsDefaultRun && runs.length > 0 && !selectedFile && activeTab === "editor") {
      // A jump into another workspace names its run; landing on the newest
      // first would flash it before the jump is consumed.
      const requested = runs.find((r) => r.id === (pendingRunId ?? restoredTab));
      if (pendingRunId && !requested) return;
      const target = requested ?? runs[0];
      dispatch(setActiveTab(target.id));
      selectTab(target.id);
    }
  }, [activeViewKey, viewKey, showTabs, runs, selectedFile, activeTab, composeTargetRunId, selectedRunId, pendingRunId, restoredTab, workspaceViewNeedsDefaultRun, dispatch, selectTab]);

  // A saved/closed draft can leave the neutral editor placeholder without a
  // file or chat. In the project view it is still a new conversation.
  useLayoutEffect(() => {
    if (mirrorOnly || !showTabs || activeViewKey !== viewKey || !runsLoaded || pendingRunId) return;
    if (activeTab === "editor" && !selectedFile && !chatTabRunId &&
        (!workspaceViewNeedsDefaultRun || runs.length === 0)) dispatch(openNewRunTab());
  }, [mirrorOnly, showTabs, activeViewKey, viewKey, runsLoaded, pendingRunId, activeTab,
    selectedFile, chatTabRunId, workspaceViewNeedsDefaultRun, runs.length, dispatch]);

  // Tab-less modes use "editor" as the neutral placeholder for a new chat.
  useEffect(() => {
    if (activeViewKey !== viewKey || showTabs) return;
    if (activeTab === "editor" && pendingRunId === null && !routeRunId) {
      dispatch(openNewRunTab());
    }
  }, [activeViewKey, viewKey, showTabs, activeTab, pendingRunId, routeRunId, dispatch]);

  useEffect(() => {
    const visibleCollectionId = collectionIdForVisibleRun(
      mode,
      activeTab,
      activeRun,
    );
    if (localSelection || visibleCollectionId === undefined) return;
    dispatch(setSelectedCollectionId(visibleCollectionId));
  }, [mode, activeTab, activeRun, dispatch, localSelection]);

  const splitEditor = !localSelection && !!openSplit && showTabs && !mirrorOnly && !!workspaceId;
  const splitReview = !localSelection && !!openSplitReview && showTabs && !mirrorOnly && !!workspaceId;
  useFileContentLoader(selectedFile, currentWorkspace?.rootPath);

  // Restore the chat once the split can host a saved editor or Review tab.
  const movedToPane = (splitEditor && activeTab === "editor" && !!selectedFile)
    || (splitReview && isReviewTab(activeTab) && reviewTabOpen);
  useLayoutEffect(() => {
    const current = store.getState().workspace;
    if (movedToPane && runsLoaded && activeViewKey === viewKey && current.workspaceViewKey === viewKey &&
        current.activeTab === activeTab) dispatch(setActiveTab(composeTargetRunId ?? "new-run"));
  }, [movedToPane, activeTab, runsLoaded, activeViewKey, viewKey, composeTargetRunId, dispatch]);

  const tabHandlers = useTabHandlers({
    activeTab,
    visitTab,
    runs: tabRuns,
    closeOnly: showTabs,
    splitEditor,
    splitReview,
    closeTab,
    selectTab,
    setActiveRunId,
    forkRun,
    setRuns,
  });

  const activeRunId = isReviewTab(activeTab) ? composeTargetRunId : isRunTab(activeTab) ? activeTab : null;
  const submittedPrompts = useSubmittedPrompts({ ownerKey, viewKey, activeRunId, pendingRunId, events: currentEvents, runs, historical: history.historical });
  const { begin: beginPrompt, accept: acceptPrompt, reject: rejectPrompt } = submittedPrompts;
  // The loaded events can briefly belong to the previous chat, and the send
  // target can point at another one.
  const sentPrompts = useSentPrompts(submittedPrompts.currentEvents,
    selectedRunId === composeTargetRunId ? composeTargetRunId : null, history.historical);

  // ── Composer send target ──
  // On the editor tab the composer has no run context of its own, so every
  // send used to start a fresh run. Default the target to the run tab the
  // user came from (previousNonEditorTab); the target pill in the composer
  // lets them retarget to another run or an explicit new chat. On run tabs
  // the target is simply that run, as before.
  // The override is stamped with the tab/workspace it was chosen on and
  // simply ignored once either changes — no reset effect needed.
  // An idle handoff has no native session yet. Never fall back to a new
  // conversation while the backend resume check is still in flight.
  const canResume = !providerInactive && (sessionResumable || (composeTargetRun?.configSnapshot?.handoffPending === true &&
    composeTargetRun.status !== "running" && composeTargetRun.status !== "queued"));
  const composerVoicePhase = voice.state.runId === composeTargetRunId ? voice.state.phase : "idle";
  useEffect(() => {
    let canceled = false;
    const checkResume = async () => {
      if (
        !providerInactive && composeTargetRunId &&
        composeTargetRun &&
        composeTargetRun.status !== "running" &&
        composeTargetRun.status !== "queued"
      ) {
        const resumable = await checkCanResume(composeTargetRunId);
        if (!canceled) setCanResume(resumable);
      } else {
        setCanResume(false);
      }
    };
    checkResume();
    return () => { canceled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composeTargetRunId, composeTargetRun?.status, providerId, providerInactive, composerVoicePhase, checkCanResume]);

  const clearAutomaticInput = useCallback(() => {
    setGoal("");
    // Automatic instructions submit no files. Keep every unsent attachment.
    if (store.getState().workspace.composerContextKey === ownerKey) clearContext();
    else dispatch(setContextItemsForKey({ key: ownerKey, items: [] }));
    if (!composeTargetRunId) {
      setDirectoryDrafts((current) => {
        const next = { ...current };
        delete next[ownerKey];
        return next;
      });
    }
  }, [setGoal, clearContext, composeTargetRunId, ownerKey, dispatch]);

  const forgetDraft = useCallback(() => {
    if (draftId && workspaceId && !composeTargetRunId) {
      dispatch(forgetWorkspaceChatDraft({ backendId: backendId ?? "local", workspaceId, draftId }));
    }
  }, [draftId, workspaceId, composeTargetRunId, backendId, dispatch]);

  const openWorktreeRun = useCallback((runId: string) => {
    if (!chatWorktree) return false;
    dispatch(setChatWorktree({ key: ownerKey, source: null }));
    forgetDraft();
    const visible = store.getState().workspace;
    if (visible.workspaceViewKey !== viewKey ||
        (visible.composerContextKey !== ownerKey && visible.composerContextKey !== composerOwnerKey(launchedContext, runId))) return false;
    dispatch(setPendingRunId(runId));
    navigate(`${WORKSPACE_BASE_PATH}/${chatWorktree.operationId}`);
    return true;
  }, [chatWorktree, dispatch, ownerKey, forgetDraft, viewKey, launchedContext, navigate]);

  const handleCreateVoiceConversation = useCallback(async () => {
    if (!readyToSend || sendingRef.current) return null;
    if (mode === "developer" && !workspaceId) {
      toast.error("Select a workspace before starting voice chat.");
      return null;
    }
    sendingRef.current = true;
    onDraftBusy?.(true);
    try {
      const revision = beginSettingsIntent();
      const runId = await createVoiceConversation(launchWorkspace, selectedCollectionId, runAdditionalDirectories, newRunSettings);
      if (!runId) return null;
      rememberSettings(newRunSettings, revision);
      if (!composeTargetRunId) void saveDraftSettingsToRun(runId, newRunSettings);
      const nextOwnerKey = composerOwnerKey(contextParts, runId);
      const state = store.getState().workspace;
      const items = state.composerContextKey === ownerKey ? state.contextItems : state.contextItemsByKey[ownerKey] ?? [];
      // Starting the microphone must not submit or discard the written draft.
      if (!composeTargetRunId) dispatch(transferConversationSettings({ fromKey: ownerKey, toKey: nextOwnerKey }));
      else dispatch(setRunConversationSettings({ key: nextOwnerKey, settings: newRunSettings }));
      dispatch(setContextItemsForKey({ key: ownerKey, items: [] }));
      dispatch(setContextItemsForKey({ key: nextOwnerKey, items }));
      dispatch(setDraftText({ key: ownerKey, text: "" }));
      dispatch(setDraftText({ key: nextOwnerKey, text: state.draftTextByKey[ownerKey] ?? "" }));
      moveTransientUploadsToOwner(ownerKey, nextOwnerKey);
      if (!composeTargetRunId && !localSelection) {
        await moveDraftBrowserTabs(ownerKey, nextOwnerKey);
        dispatch(transferRightPaneContext({ fromKey: ownerKey, toKey: nextOwnerKey, workspaceViewKey: viewKey }));
        attachAppRun?.(ownerKey, runId, launchedContext);
      }
      if (chatWorktree) return openWorktreeRun(runId) ? runId : null;
      if (selectCompanionRun) {
        selectCompanionRun(runId);
        forgetDraft();
        return runId;
      }
      const visible = store.getState().workspace;
      if (visible.workspaceViewKey !== viewKey ||
          (visible.composerContextKey !== ownerKey && visible.composerContextKey !== nextOwnerKey)) return null;
      dispatch(setActiveTab(runId));
      forgetDraft();
      showSubmittedRun(runId);
      return runId;
    } finally {
      sendingRef.current = false;
      onDraftBusy?.(false);
    }
  }, [readyToSend, mode, workspaceId, createVoiceConversation, launchWorkspace, selectedCollectionId, chatWorktree, openWorktreeRun, launchedContext,
    runAdditionalDirectories, newRunSettings, composeTargetRunId, beginSettingsIntent, rememberSettings, saveDraftSettingsToRun, contextParts, ownerKey, dispatch, attachAppRun, viewKey, showSubmittedRun, localSelection, selectCompanionRun, forgetDraft, onDraftBusy]);

  const handoffDisabled = handingOff || composerVoicePhase !== "idle" || !!runQueue.controls?.queue?.messages.length;
  const handleExecute = useCallback(async (message?: string, options: McpAppMessageOptions & { handoff?: ComposerHandoff } = {}) => {
    if (companionIsCurrent && !companionIsCurrent()) return null;
    const { handoff } = options;
    const destination = handoff && providerSpaces.find((space) => space.id === handoff.targetSpaceId);
    if (handoff) {
      if (!providerInactive || !conversationSettingsReady || handoffDisabled || !destination ||
          message !== undefined || options.target === "new" || !composeTargetRunId || !composeTargetRun) return null;
    } else if (!readyToSend) return null;
    const currentState = store.getState().workspace;
    if (currentState.pendingRunHandoffs[ownerKey]) return null;
    const draft = currentState.draftTextByKey[ownerKey] ?? goal;
    const files = getTransientUploadsForOwner(ownerKey);
    const items = currentState.composerContextKey === ownerKey ? currentState.contextItems : currentState.contextItemsByKey[ownerKey] ?? contextItems;
    const text = (message ?? draft).trim() || (message === undefined ? composerAnnotationPrompt(items) : "");
    if (!hasComposerMessage(text, files.length, items)) return null;
    if (mode === "developer" && !workspaceId) {
      toast.error("Select a workspace before sending a prompt.");
      return null;
    }
    const targetRunId = options.target === "new" ? null : composeTargetRunId;
    const targetRun = targetRunId ? composeTargetRun : undefined;
    if (targetRunId && !targetRun) return null;
    const appEdit = targetRun && !targetRun.isReplica && targetRun.configSnapshot?.htmlAppEditRunId === targetRunId;
    if (handoff && (runQueue.controls?.editing || store.getState().runQueue?.byOwner[ownerKey]?.messages.length ||
        targetRun?.status === "running" || targetRun?.status === "queued")) return null;
    if (message === undefined && runQueue.controls?.editing) {
      runQueue.saveEdit(text, [...items]);
      return targetRunId;
    }
    const live = targetRun?.status === "running" || targetRun?.status === "queued";
    const queued = store.getState().runQueue?.byOwner[ownerKey];
    if (targetRunId && supportsTurnSteer && (live || !!queued?.messages.length)) {
      const id = runQueue.enqueue(text, [...items, ...(appContext?.(ownerKey) ?? [])], files);
      if (!id) return null;
      rememberSettings(conversationSettings, beginSettingsIntent());
      if (message === undefined) {
        dispatch(setDraftText({ key: ownerKey, text: "" }));
      }
      dispatch(setContextItemsForKey({ key: ownerKey, items: [] }));
      if (queued?.mode === "steer" && live) void runMessageQueue.send(ownerKey, id, "steer");
      return targetRunId;
    }
    if (sendingRef.current || live) {
      if (message !== undefined) throw new Error("Wait for the current response or stop it before sending another message");
      return null;
    }
    if (message !== undefined && targetRunId && !canResume && !appEdit) {
      throw new Error("This conversation cannot be resumed. Start a new chat.");
    }
    sendingRef.current = true;
    if (!composeTargetRunId) onDraftBusy?.(true);
    const submitted = [...items];
    const uploadSubmission = createUploadSubmission(files);
    let clientPromptId: string | undefined;
    let accepted = false;
    try {
      const submittedProviderId = destination?.providerId ?? providerId;
      const revision = beginSettingsIntent(submittedProviderId);
      const order = messageSubmissionOrder();
      const runContext = [...submitted, ...(appContext?.(ownerKey) ?? [])];
      const continuing = !!targetRunId && !!targetRun && (canResume || appEdit || !!handoff);
      clientPromptId = beginPrompt(text, runContext, files, continuing ? targetRunId : null, chatWorktree);
      if (continuing && (history.historical || !history.following)) void history.loadLatest();
      const attachments = uploadSubmission.files.length > 0 ? await serializeAttachments(uploadSubmission.files) : undefined;
      if (companionIsCurrent && !companionIsCurrent()) return null;
      let submittedSettings = continuing ? conversationSettings : newRunSettings;
      if (handoff && targetRun) {
        const updated = await dispatch(handoffRun(targetRun, handoff.targetSpaceId, handoff.selection));
        if (!updated) return null;
        setRuns((current) => current.map((run) => run.id === updated.id ? updated : run));
        const settings = conversationSettingsFrom(updated.configSnapshot);
        if (!settings || settings.model !== handoff.selection.model || updated.providerId !== submittedProviderId) {
          toast.error("The selected model is unavailable. Choose a model and send again.");
          return null;
        }
        submittedSettings = settings;
      }
      let nextRunId: string | null;
      if (continuing) {
        const directories = getProviderVariantById(submittedProviderId)?.supportsAdditionalDirectories ? additionalDirectories : undefined;
        const success = await continueRun(targetRunId!, text, submittedSettings.model, attachments, runContext, directories, submittedSettings, clientPromptId);
        nextRunId = success ? targetRunId : null;
      } else {
        nextRunId = await executeRun(text, launchWorkspace, providerId, selectedModel, attachments,
          runContext, selectedCollectionId, runAdditionalDirectories, newRunSettings, clientPromptId);
      }
      if (!nextRunId) return null;
      rememberSettings(submittedSettings, revision, submittedProviderId);
      if (!sideChat) dispatch(rememberSentModel({ backendId, providerId: submittedProviderId, spaceId: destination?.id ?? spaceId, settings: submittedSettings, order }));
      if (!chatWorktree) {
        acceptPrompt(clientPromptId, nextRunId);
        accepted = true;
      }

      const nextOwnerKey = composerOwnerKey(contextParts, nextRunId);
      const state = store.getState().workspace;
      const current = state.composerContextKey === ownerKey ? state.contextItems : state.contextItemsByKey[ownerKey] ?? [];
      const remaining = withoutSubmittedContext(current, submitted);
      const draft = state.draftTextByKey[ownerKey] ?? "";
      const remainingDraft = message === undefined && draft.trim() === text ? "" : draft;
      dispatch(setContextItemsForKey({ key: ownerKey, items: remaining }));
      dispatch(setDraftText({ key: ownerKey, text: remainingDraft }));
      if (!composeTargetRunId) {
        void saveDraftSettingsToRun(nextRunId, conversationSettings);
        dispatch(transferConversationSettings({ fromKey: ownerKey, toKey: nextOwnerKey }));
        dispatch(setContextItemsForKey({ key: ownerKey, items: [] }));
        dispatch(setContextItemsForKey({ key: nextOwnerKey, items: remaining }));
        dispatch(setDraftText({ key: ownerKey, text: "" }));
        dispatch(setDraftText({ key: nextOwnerKey, text: remainingDraft }));
        if (!localSelection) {
          await moveDraftBrowserTabs(ownerKey, nextOwnerKey);
          dispatch(transferRightPaneContext({ fromKey: ownerKey, toKey: nextOwnerKey, workspaceViewKey: viewKey }));
        }
      } else if (!continuing) {
        dispatch(setRunConversationSettings({ key: nextOwnerKey, settings: newRunSettings }));
      }
      setUploadedFiles(uploadSubmission.accept(getTransientUploadsForOwner(ownerKey)));
      if (!composeTargetRunId) moveTransientUploadsToOwner(ownerKey, nextOwnerKey, { merge: true });
      attachAppRun?.(ownerKey, nextRunId, launchedContext);
      if (chatWorktree) {
        if (openWorktreeRun(nextRunId)) {
          acceptPrompt(clientPromptId, nextRunId, workspaceViewKey(launchedContext));
          accepted = true;
        }
        return nextRunId;
      }
      if (selectCompanionRun) {
        if (nextRunId !== composeTargetRunId) {
          selectCompanionRun(nextRunId);
          forgetDraft();
        }
        return nextRunId;
      }
      const visible = store.getState().workspace;
      if (visible.workspaceViewKey !== viewKey ||
          (visible.composerContextKey !== ownerKey && visible.composerContextKey !== nextOwnerKey)) return nextRunId;
      if (isReviewTab(visible.activeTab)) {
        dispatch(setReviewRunId(nextRunId));
        selectTab(nextRunId);
      } else {
        dispatch(setActiveTab(nextRunId));
        if (continuing) selectTab(nextRunId);
      }
      forgetDraft();
      showSubmittedRun(nextRunId);
      return nextRunId;
    } finally {
      uploadSubmission.close();
      if (!accepted && clientPromptId) rejectPrompt(clientPromptId);
      sendingRef.current = false;
      if (!composeTargetRunId) onDraftBusy?.(false);
    }
  }, [goal, contextItems, runAdditionalDirectories, additionalDirectories, mode, workspaceId, launchWorkspace, launchedContext, chatWorktree, openWorktreeRun,
    providerInactive, providerSpaces, conversationSettingsReady, handoffDisabled, setRuns,
    selectedModel, conversationSettings, newRunSettings, readyToSend, beginSettingsIntent, rememberSettings, saveDraftSettingsToRun, executeRun, continueRun, composeTargetRunId, composeTargetRun, selectTab, canResume,
    setUploadedFiles, dispatch, providerId, spaceId, backendId, selectedCollectionId, showSubmittedRun, ownerKey, contextParts, appContext, attachAppRun, viewKey, supportsTurnSteer, runQueue, beginPrompt, acceptPrompt, rejectPrompt, history, localSelection, selectCompanionRun, companionIsCurrent, forgetDraft, onDraftBusy, sideChat]);

  // Auto-execute an instruction queued by the workspace UI.
  useEffect(() => {
    if (!autoExecute) { autoExecuteConsumed.current = false; return; }
    if (autoExecuteConsumed.current) return;
    if (goal && conversation.ready && !loadingProviders) {
      // Claim this request before dispatching intent: that dispatch can rerender
      // the page before the scheduled state update consumes autoExecute.
      autoExecuteConsumed.current = true;
      queueMicrotask(() => setAutoExecute(false));
      if (!readyToSend || (mode === "developer" && !workspaceId)) return;
      if (chatWorktree) {
        void handleExecute();
        return;
      }
      // Same rule as handleExecute: a live run is not a place to start another.
      if (activeRun && (activeRun.status === "running" || activeRun.status === "queued")) return;
      const run = async () => {
        const revision = beginSettingsIntent();
        const order = messageSubmissionOrder();
        if (activeRunId && canResume && activeRun && activeRun.status !== "running") {
          const success = (await continueRun(
            activeRunId,
            goal,
            selectedModel,
            undefined,
            undefined,
            runAdditionalDirectories,
            conversationSettings,
          )) ?? false;
          if (success) {
            rememberSettings(conversationSettings, revision);
            dispatch(rememberSentModel({ backendId, providerId, spaceId, settings: conversationSettings, order }));
            clearAutomaticInput();
          }
        } else {
          const newRunId = await executeRun(
            goal,
            selectedWorkspace,
            providerId,
            selectedModel,
            undefined,
            undefined,
            selectedCollectionId,
            runAdditionalDirectories,
            newRunSettings,
          );
          if (newRunId) {
            rememberSettings(newRunSettings, revision);
            dispatch(rememberSentModel({ backendId, providerId, spaceId, settings: newRunSettings, order }));
            const nextOwnerKey = composerOwnerKey(contextParts, newRunId);
            if (!composeTargetRunId) {
              void saveDraftSettingsToRun(newRunId, newRunSettings);
              dispatch(transferConversationSettings({ fromKey: ownerKey, toKey: nextOwnerKey }));
              await moveDraftBrowserTabs(ownerKey, nextOwnerKey);
            } else {
              dispatch(setRunConversationSettings({ key: nextOwnerKey, settings: newRunSettings }));
            }
            clearAutomaticInput();
            if (!composeTargetRunId) {
              moveTransientUploadsToOwner(ownerKey, nextOwnerKey, { merge: true });
              dispatch(transferRightPaneContext({ fromKey: ownerKey, toKey: nextOwnerKey, workspaceViewKey: viewKey }));
            }
            const visible = store.getState().workspace;
            if (visible.workspaceViewKey !== viewKey ||
                (visible.composerContextKey !== ownerKey && visible.composerContextKey !== nextOwnerKey)) return;
            dispatch(setActiveTab(newRunId));
            forgetDraft();
            showSubmittedRun(newRunId);
          }
        }
      };
      run();
    }
  }, [autoExecute, goal, chatWorktree, handleExecute, executeRun, continueRun, mode, workspaceId, selectedWorkspace, providerId, spaceId, backendId, selectedModel, conversationSettings, newRunSettings, conversation.ready, loadingProviders, readyToSend, beginSettingsIntent, rememberSettings, saveDraftSettingsToRun, selectedCollectionId, runAdditionalDirectories, showSubmittedRun, dispatch, activeRunId, canResume, activeRun, clearAutomaticInput, ownerKey, contextParts, composeTargetRunId, forgetDraft, viewKey]);

  const runLabel = (r: { title?: string; goal: string }) =>
    r.title?.trim() ? r.title : r.goal;

  // Pill data for the composer: only when retargeting is possible (editor tab
  // with existing runs). Null hides the pill entirely.
  const sendTarget = isRetargetable
    ? {
        runId: composeTargetRunId,
        label: composeTargetRun ? runLabel(composeTargetRun) : "New chat",
        options: [
          { runId: null as string | null, label: "New chat" },
          ...runs
            .slice(0, 10)
            .map((r) => ({ runId: r.id as string | null, label: runLabel(r) })),
        ],
      }
    : null;

  const handleSendTargetChange = useCallback(
    (runId: string | null) => {
      if (isReviewTab(activeTab)) { dispatch(setReviewRunId(runId)); return; }
      setComposeTargetOverride({
        tab: activeTab,
        workspace: workspaceId,
        value: runId ?? "new",
      });
    },
    [activeTab, workspaceId, dispatch],
  );

  // The run the composer acts on — the retarget target on the editor tab,
  // otherwise the active tab's run. Drives the input's running/stop state and
  // context-usage ring.
  const composerRun = composeTargetRun;

  const showNewRunTab = isNewRunTab(activeTab);

  // Until the list is known, this may be an empty workspace or one with runs.
  // Keep its chrome hidden during that unresolved frame instead of briefly
  // showing tabs and a pinned composer before the centered empty layout.
  const isEmptyViewCandidate =
    runs.length === 0 &&
    !selectedFile &&
    openIssueTabs.length === 0 &&
    !showNewRunTab && (splitReview || !reviewTabOpen);
  const showEmptyState = runsLoaded && isEmptyViewCandidate;
  const isEmptyStatePending = !runsLoaded && isEmptyViewCandidate;

  const showInput =
    showEmptyState || isRunTab(activeTab) || isNewRunTab(activeTab);

  return {
    // State
    runQueue: runQueue.controls,
    ownerKey,
    contextParts,
    goal,
    setGoal,
    uploadedFiles,
    contextItems,
    setUploadedFiles,
    additionalDirectories,
    setAdditionalDirectories,
    canResume,
    selectedModel,
    conversationSettings,
    providerInactive,
    conversationSettingsReady,
    setConversationSettings: conversation.changeSettings,
    handleSettingsConfigChange: conversation.changeConfig,
    activeTab,
    selectedFile,
    splitEditor,
    splitReview,
    openIssueTabs,
    reviewTabOpen,
    runs,
    tabRuns,
    runsLoaded,
    activeRun,
    activeRunId,
    composerRun,
    sendTarget,
    currentEvents: submittedPrompts.currentEvents,
    sentPrompts,
    isTranscriptLoading,
    currentTurns,
    isLoading: isLoading || submittedPrompts.isSubmitting || handingOff,
    isSubmitting: submittedPrompts.isSubmitting,
    eventsEndRef,
    history,
    currentWorkspace,
    showEmptyState: showEmptyState && !submittedPrompts.hasSubmittedPrompt,
    isEmptyStatePending: isEmptyStatePending && !submittedPrompts.hasSubmittedPrompt,
    showInput,
    showNewRunTab: showNewRunTab && !submittedPrompts.hasSubmittedPrompt,
    // Handlers
    handleModelChange,
    handleExecute,
    handleCreateVoiceConversation,
    handleQueueSnapshot,
    handleSendTargetChange,
    providerSpaces,
    handleDraftSpaceChange,
    handleHandoff,
    handoffDisabled,
    handleNewConversationContextChange,
    chatWorktree,
    changeChatWorktree: codeDraft && !currentWorkspace?.isReplica ? changeChatWorktree : undefined,
    setAutoExecute,
    ...tabHandlers,
  };
}
