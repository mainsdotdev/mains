import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { normalizeAssistantAvatar, type Assistant, type AssistantWelcome, type AssistantMessageContext, type AssistantExecution, type SendAssistantMessage } from "@mains/contracts/assistants";
import { CHANNELS } from "@mains/contracts/channels";
import type { RunStatus } from "@mains/contracts/runs";
import { useSendAssistantMessageMutation, useRespondAssistantWelcomeMutation, usePrepareAssistantWelcomeMutation } from "@/lib/redux/api/assistantsApi";
import { useGetRunByIdQuery, useAbortRunMutation, useGetWorkspaceQuery } from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { isElectron } from "@/lib/platform";
import { getProviderVariant } from "@/lib/provider-variants";
import { setComposerContextKey, setContextItemsForKey, setDraftText } from "@/lib/redux/slices/workspaceSlice";
import { useRunHistory } from "@/features/workspace/hooks/use-run-history";
import { useSentPrompts } from "@/features/workspace/hooks/use-sent-prompts";
import { useStreamingEvents } from "@/features/workspace/hooks/use-streaming-events";
import { useVoiceChatPresence } from "@/features/workspace/hooks/use-voice-chat-presence";
import { useToolApproval } from "@/features/workspace/hooks/use-tool-approval";
import { useShownRequest } from "@/features/workspace/hooks/use-waiting-chats";
import { ComposerOwnerContext } from "@/hooks/pane-context";
import { useComposerContext } from "@/features/workspace/hooks/use-composer-context";
import { PluginLogoProvider } from "@/features/workspace/hooks/use-plugin-logos";
import { WorkspaceEvents } from "@/features/workspace/components/workspace-events";
import { AssistantProfileSetupCard } from "./assistant-profile-setup";
import { AssistantWelcomeCard } from "./assistant-welcome-card";
import { WorkspaceInput } from "@/features/workspace/components/workspace-input";
import type { FollowUpAnchor } from "@/features/workspace/components/follow-up-suggestion";
import { AsyncQuestionDialogProvider, ComposerSlot, useAsyncQuestionDialog } from "@/features/workspace/components/tools/async-question-dialog";
import { isAssistantReplyStreaming } from "@/features/workspace/lib/assistant-transcript-view";
import { buildRunContextPayload } from "@/features/workspace/lib/run-context-payload";
import { withoutSubmittedContext, type ContextItem } from "@/features/workspace/lib/composer-context";
import { serializeAttachments } from "@/features/workspace/lib/run-helpers";
import { setRightPaneContextKey, transferRightPaneContext } from "@/lib/redux/slices/appSettingsSlice";
import { getTransientUploadsForOwner, useTransientUploads } from "@/features/workspace/hooks/use-transient-uploads";
import { mergeTranscriptStreams } from "@/features/workspace/lib/merge-transcript-streams";
import { omitCompletedCodexPreviews } from "@/features/workspace/lib/run-event-mappers";
import { createRunCache } from "@/features/workspace/lib/run-cache";
import { CONTENT_COLUMN_GUTTER } from "@/features/workspace/lib/content-column";
import type { RunEvent, Run as WorkspaceRun } from "@/features/workspace/types";
import { Button, Text, type UploadedFile } from "@/components/ui";
import { getTransport, onTransportChange } from "@/lib/transport";
import { mateChatKey } from "../lib/assistant-navigation";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import { AssistantMonogram } from "./assistant-monogram";
import { AVATAR_COLORS } from "./assistant-avatar";
import { errorText } from "../lib/assistant-ui";
import { conversationAvatarState, type AssistantAvatarState } from "../lib/assistant-avatar-activity";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import type { McpAppScope } from "@/features/workspace/lib/mcp-app-panel";
import type { McpAppMessageOptions } from "@/features/workspace/lib/mcp-app-context";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { FloatingChatOverlay } from "@/features/workspace/components/floating-chat-overlay";
import type { AssistantBrowserChatContext, AssistantBrowserChatInput } from "../../../../shared/browser-chat-window";
import { AssistantBrowserChatHost } from "./assistant-browser-chat-host";

const keepProfile = () => {};
const EMPTY_EVENTS: RunEvent[] = [];

export function AssistantChat({ assistant, welcome, animateWelcome, welcomeName, selectedRunId, onSelectRun, onOpenDetails, onOpenChats, onAvatarState, browserWindow }: {
  assistant: Assistant;
  welcome?: AssistantWelcome;
  animateWelcome?: boolean;
  welcomeName?: ReactNode;
  selectedRunId: string | null;
  onSelectRun(id: string | null): void;
  onOpenDetails(): void;
  onOpenChats(): void;
  onAvatarState?(state: AssistantAvatarState | undefined): void;
  browserWindow?: AssistantBrowserChatContext;
}) {
  // The route adds the welcome run ID after this chat mounts.
  const [animateIntro] = useState(animateWelcome);
  const welcomeColumnRef = useRef<HTMLDivElement>(null);
  const archived = assistant.isArchived;
  const waitingWelcome = !archived && welcome && welcome.state !== "started" ? welcome : undefined;
  const chatRunId = waitingWelcome ? null : selectedRunId;
  const backendId = useAppSelector(state => state.backends.activeBackendId);
  const companionOwner = useContext(ComposerOwnerContext);
  const ownerKey = companionOwner ?? browserWindow?.ownerKey ?? mateChatKey(backendId, assistant.id, selectedRunId);
  const browser = useBrowserPanel();
  const expanded = !companionOwner && browser.isExpanded && browser.ownerKey === ownerKey;
  const { chatMode, chatVisible, setChatMode } = browser;
  const inBrowserWindow = !!browserWindow;
  const wasExpanded = useRef(false);
  useLayoutEffect(() => {
    if (!inBrowserWindow && expanded && !wasExpanded.current && chatVisible) {
      setChatMode(selectedRunId ? "details" : "input");
    }
    wasExpanded.current = expanded;
  }, [inBrowserWindow, expanded, chatVisible, setChatMode, selectedRunId]);
  const dispatch = useAppDispatch();
  useLayoutEffect(() => {
    if (companionOwner) return;
    dispatch(setComposerContextKey(ownerKey));
    dispatch(setRightPaneContextKey({ ownerKey, browserExpansionKey: ownerKey }));
  }, [dispatch, ownerKey, companionOwner]);
  const message = useAppSelector(state => state.workspace.draftTextByKey[ownerKey] ?? "");
  const setMessage = useCallback((text: string) => {
    dispatch(setDraftText({ key: ownerKey, text }));
    if (inBrowserWindow) void window.api.browserChat.postAction({ type: "draft", ownerKey, draft: text });
  }, [dispatch, ownerKey, inBrowserWindow]);
  const context = useComposerContext();
  const transport = useSyncExternalStore(onTransportChange, getTransport);
  const { currentData: run, refetch: refreshRun, error: runError, isFetching: loadingRun } = useGetRunByIdQuery(chatRunId ?? "", { skip: !chatRunId });
  const { currentData: workspace } = useGetWorkspaceQuery(run?.workspaceId ?? "", { skip: !run?.workspaceId });
  const belongs = !chatRunId || run?.assistantId === assistant.id;
  const runProblem = runError ? errorText(runError)
    : run === null ? "This conversation could not be found."
    : run && !belongs ? "This conversation belongs to another mate." : null;
  const voiceRunId = chatRunId && belongs && !archived && run?.providerId === "codex" && !run.isArchived && !run.isReplica
    ? chatRunId : null;
  useVoiceChatPresence(expanded ? null : voiceRunId);
  const [cache] = useState(createRunCache);
  const { runEvents, runTurns, load, history } = useRunHistory(cache, belongs ? chatRunId : null);
  const persistedEvents = chatRunId ? runEvents[chatRunId] ?? EMPTY_EVENTS : EMPTY_EVENTS;
  const turns = chatRunId ? runTurns[chatRunId] ?? [] : [];
  const persistedIds = useMemo(() => new Set(persistedEvents.flatMap(event => typeof event.metadata?.streamId === "string" ? [event.metadata.streamId] : [])), [persistedEvents]);
  const { streamingEvents, clearTurnStreams } = useStreamingEvents(belongs ? chatRunId : null, persistedIds);
  const events = useMemo(() => mergeTranscriptStreams(
    chatRunId ? omitCompletedCodexPreviews(persistedEvents, chatRunId) : persistedEvents,
    streamingEvents, history.historical,
  ), [chatRunId, persistedEvents, streamingEvents, history.historical]);
  const sentPrompts = useSentPrompts(events, chatRunId, history.historical);
  const [files, setFiles] = useTransientUploads(ownerKey);
  const uploadRevision = useRef(0);
  const uploadWrite = useRef<Promise<void>>(Promise.resolve());
  const [draftRevision, setDraftRevision] = useState(0);
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState<SendAssistantMessage | null>(null);
  const [preparing, setPreparing] = useState(false);
  const sendingRef = useRef(false);
  const [send, sending] = useSendAssistantMessageMutation();
  const [abort] = useAbortRunMutation();
  const [respondWelcome, welcomeResponse] = useRespondAssistantWelcomeMutation();
  const [prepareWelcome, welcomePreparation] = usePrepareAssistantWelcomeMutation();
  // New standalone work always starts in Work. Already accepted welcomes keep their delivery target.
  const execution = useMemo<AssistantExecution>(() => waitingWelcome?.answer != null
    ? waitingWelcome.execution ?? { mode: "work" } : { mode: "work" }, [waitingWelcome]);
  const answerWelcome = async (answer: string | null) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setFailure("");
    try {
      const result = await respondWelcome({ accountId: assistant.accountId, id: assistant.id, answer, execution }).unwrap();
      if (bound.current && getTransport() === transport && answer !== null) onSelectRun(result.runId);
    } catch (error) { if (bound.current) setFailure(errorText(error)); }
    finally { sendingRef.current = false; }
  };
  const retryWelcome = async () => {
    setFailure("");
    try { await prepareWelcome({ accountId: assistant.accountId, id: assistant.id }).unwrap(); }
    catch (error) { if (bound.current) setFailure(errorText(error)); }
  };
  const { pendingApprovals, respond } = useToolApproval(run && belongs && !archived ? [run] : []);
  const approval = pendingApprovals.find(item => item.runId === chatRunId);
  // The browser's separate chat window shows the request itself.
  useShownRequest(expanded && chatVisible && browser.nativeOverlay && !inBrowserWindow ? approval?.runId : null);
  const bound = useRef(true);
  const eventsEndRef = useRef<HTMLDivElement>(null!);
  const [followUpAnchor, setFollowUpAnchor] = useState<FollowUpAnchor | null>(null);
  useEffect(() => { bound.current = true; return () => { bound.current = false; }; }, []);
  useEffect(() => { if (belongs && chatRunId) void load(chatRunId, "latest"); }, [belongs, chatRunId, load]);
  useEffect(() => { if (run && run.status !== "running" && run.status !== "queued") clearTurnStreams(run.status !== "succeeded"); }, [run, clearTurnStreams]);
  useEffect(() => {
    if (!chatRunId || !belongs) return;
    let attached = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = undefined; if (attached) { void refreshRun(); void load(chatRunId); } }, 150);
    };
    const update = (payload: unknown) => { if ((payload as { runId?: string })?.runId === chatRunId) refresh(); };
    const off = [CHANNELS.runs.statusChanged, CHANNELS.runs.eventPersisted, CHANNELS.runs.updated].map(channel => transport.subscribe(channel, update));
    const reconnect = transport.onStatusChange(status => { if (status === "connected") refresh(); });
    window.addEventListener("focus", refresh);
    return () => { attached = false; clearTimeout(timer); off.forEach(stop => stop()); reconnect(); window.removeEventListener("focus", refresh); };
  }, [chatRunId, belongs, transport, refreshRun, load]);
  const visibleRun = useMemo<WorkspaceRun | undefined>(() => run && belongs ? {
    ...run, goal: run.goal ?? "", title: run.title ?? undefined, lastError: run.lastError ?? undefined,
    startedAt: run.startedAt == null ? undefined : new Date(run.startedAt), endedAt: run.endedAt == null ? undefined : new Date(run.endedAt), createdAt: new Date(run.createdAt),
  } : undefined, [run, belongs]);
  const working = run?.status === "running" || run?.status === "queued";
  const streamingReply = useMemo(() => working && !history.historical && isAssistantReplyStreaming(events), [events, history.historical, working]);
  const sharedPanel = useMcpAppPanel();
  const appPanel = companionOwner ? null : sharedPanel;
  const registerAppConversation = appPanel?.registerConversation;
  const attachAppRun = appPanel?.attachRun;
  const appContext = appPanel?.appContext;
  const appScope = useMemo<McpAppScope>(() => ({
    backendId, assistantId: assistant.id, spaceId: run?.spaceId ?? assistant.spaceId,
    providerId: run?.providerId ?? assistant.providerId, mode: run?.mode ?? execution.mode,
    workspaceId: run?.workspaceId ?? (execution.mode === "developer" ? execution.workspaceId : undefined),
    collectionId: run?.collectionId ?? null,
  }), [backendId, assistant.id, assistant.spaceId, assistant.providerId, run?.spaceId, run?.providerId, run?.mode, run?.workspaceId, run?.collectionId, execution]);
  const submit = useCallback(async (appMessage?: string, options?: McpAppMessageOptions, input?: AssistantBrowserChatInput): Promise<string | null> => {
    const content = input?.draft ?? appMessage ?? message;
    const submitted = input ? input.items as ContextItem[] : context.items;
    const submittedFiles = input ? getTransientUploadsForOwner(ownerKey) : files;
    if (archived || appMessage !== undefined && pending) return null;
    if (sendingRef.current || working && !pending || !belongs || !content.trim() && !submittedFiles.length && !submitted.length && !pending) return null;
    sendingRef.current = true;
    setPreparing(true);
    setFailure("");
    try {
      const newChat = options?.target === "new";
      const request = pending ?? {
        accountId: assistant.accountId,
        assistantId: assistant.id,
        message: content.trim() || "Use the attached context.",
        requestId: waitingWelcome && !newChat ? `welcome-${assistant.id}` : crypto.randomUUID(),
        ...(selectedRunId && !newChat ? { runId: selectedRunId } : {}),
        ...(!chatRunId || newChat ? { execution } : {}),
        context: buildRunContextPayload([...submitted, ...(appContext?.(ownerKey) ?? [])],
          submittedFiles.length ? await serializeAttachments(submittedFiles) : undefined) as AssistantMessageContext,
      };
      if (!bound.current || getTransport() !== transport) return null;
      setPending(request);
      const result = await send(request).unwrap();
      // A companion can finish its first send after its parent chat has
      // left the screen. Bind the result to that original group only.
      if (getTransport() !== transport || (!bound.current && !companionOwner)) return null;
      if (bound.current) {
        setPending(null);
        setDraftRevision(revision => revision + 1);
      }
      if (getTransientUploadsForOwner(ownerKey) === submittedFiles) setFiles([]);
      dispatch((apply, getState) => {
        const current = getState().workspace;
        if (!input || current.draftTextByKey[ownerKey] === content) apply(setDraftText({ key: ownerKey, text: "" }));
        const items = current.composerContextKey === ownerKey ? current.contextItems : current.contextItemsByKey[ownerKey] ?? [];
        apply(setContextItemsForKey({ key: ownerKey, items: withoutSubmittedContext(items, submitted) }));
      });
      if (bound.current && chatRunId) { void refreshRun(); void load(chatRunId, "latest"); }
      const scope = request.execution ? { ...appScope, mode: request.execution.mode,
        workspaceId: request.execution.mode === "developer" ? request.execution.workspaceId : undefined, collectionId: null } : appScope;
      attachAppRun?.(ownerKey, result.runId, scope);
      if (!companionOwner && !selectedRunId) {
        const nextOwnerKey = runOwnerKey(backendId, result.runId);
        dispatch(transferRightPaneContext({ fromKey: ownerKey, toKey: nextOwnerKey }));
        void window.api?.browser?.reassignTabs?.(ownerKey, nextOwnerKey).catch(error => console.error("Could not move the chat's browser tabs", error));
      }
      onSelectRun(result.runId);
      return result.runId;
    } catch (error) { if (bound.current) setFailure(errorText(error)); return null; }
    finally { sendingRef.current = false; if (bound.current) setPreparing(false); }
  }, [companionOwner, message, pending, working, belongs, archived, files, context.items, assistant.accountId, assistant.id, waitingWelcome, selectedRunId, chatRunId, execution, appContext, ownerKey, backendId, transport, send, dispatch, setFiles, refreshRun, load, appScope, attachAppRun, onSelectRun]);
  useLayoutEffect(() => {
    if (inBrowserWindow || archived || !belongs || waitingWelcome || chatRunId && !run) return;
    return registerAppConversation?.({ scope: appScope, ownerKey, runId: chatRunId ?? undefined, send: submit });
  }, [inBrowserWindow, registerAppConversation, archived, belongs, waitingWelcome, chatRunId, run, appScope, ownerKey, submit]);
  const stop = useCallback(() => { if (chatRunId) void abort(chatRunId).unwrap().catch(error => { if (bound.current) setFailure(errorText(error)); }); }, [chatRunId, abort]);
  const variant = assistant.providerId === "codex" ? "codex" : "claude";
  const mateColor = AVATAR_COLORS[normalizeAssistantAvatar(assistant.avatar).color].fill;
  const mateStyle = { "--mate-color": mateColor } as CSSProperties;
  const pendingMessage = browserWindow?.pendingMessage ?? pending?.message;
  const busy = preparing || sending.isLoading || !!browserWindow?.submitting;
  const deliveryError = failure || browserWindow?.failure;
  const changeFiles = (next: UploadedFile[]) => {
    setFiles(next);
    if (!inBrowserWindow) return;
    const revision = ++uploadRevision.current;
    uploadWrite.current = serializeAttachments(next).then(async uploads => {
      if (revision !== uploadRevision.current) return;
      const result = await window.api.browserChat.postAction({ type: "uploads", ownerKey, uploads });
      if (!result.success) throw new Error(result.error);
    });
    void uploadWrite.current.catch(error => { if (bound.current) setFailure(errorText(error)); });
  };
  const submitComposer = async (followUp?: string) => {
    const draft = followUp ?? message;
    if (!inBrowserWindow) {
      await submit(undefined, undefined, followUp === undefined ? undefined : { draft, items: context.items });
      return;
    }
    if (sendingRef.current || busy) return;
    sendingRef.current = true;
    setPreparing(true);
    setFailure("");
    try {
      await uploadWrite.current;
      const result = await window.api.browserChat.postAction({ type: "assistantSubmit", ownerKey, draft, items: context.items });
      if (!result.success) throw new Error(result.error);
    } catch (error) { if (bound.current) setFailure(errorText(error)); }
    finally { sendingRef.current = false; if (bound.current) setPreparing(false); }
  };
  const failureNotice = deliveryError && (
    <div className="mx-auto flex w-full max-w-210 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs text-danger">
      <span role="alert" className="max-h-32 min-w-0 flex-1 basis-48 overflow-y-auto wrap-anywhere">{deliveryError}</span>
      {pendingMessage != null && <Button variant="ghost" className="shrink-0" disabled={busy} onClick={() => void submitComposer()}>Check delivery</Button>}
    </div>
  );
  const { supportsFollowUpSuggestions, supportsStoredSuggestionActions } = getProviderVariant(variant);
  const canShowFollowUp = isElectron && !archived && !run?.isArchived && !history.historical &&
    (!expanded || chatMode === "details") && (!waitingWelcome || waitingWelcome.state === "skipped");
  const followUpTurn = canShowFollowUp && supportsFollowUpSuggestions ? turns.at(-1) : undefined;
  const onFollowUpAnchorChange = canShowFollowUp && (supportsStoredSuggestionActions || followUpTurn)
    ? setFollowUpAnchor : undefined;
  const composer = <WorkspaceInput assistantComposer goal={pendingMessage ?? message} onGoalChange={setMessage} sentPrompts={sentPrompts} onSubmit={submitComposer} onStop={stop}
    isLoading={busy} disabled={pendingMessage != null || !belongs} sendDisabled={pendingMessage != null} activeRun={visibleRun}
    followUpTurn={followUpTurn} followUpAnchor={followUpAnchor}
    canResume={!!chatRunId} providerId={assistant.providerId} mode={run?.mode ?? "work"} selectedModel={assistant.model}
    onModelChange={keepProfile} settingsConfig={assistant.conversationSettings.config} onSettingsConfigChange={keepProfile}
    allowVoice={!!voiceRunId} showGoalButton={false}
    workspacePath={chatRunId ? workspace?.rootPath : undefined} uploadedFiles={files} onUploadedFilesChange={changeFiles}
    placeholder={`Message ${assistant.name}…`} inputLabel={`Message ${assistant.name}`} isNewRunTabActive={!expanded && !chatRunId}
    layout={expanded ? "floating" : chatRunId || waitingWelcome ? "default" : "centered"}
    floatingChatMode={chatMode} floatingAutoFocus={expanded && chatMode === "details"} onFloatingFocus={() => setChatMode("details")} />;
  const welcomeCard = waitingWelcome && <div ref={welcomeColumnRef} className="mx-auto w-full max-w-210">
    <AssistantMonogram name={assistant.name} providerId={assistant.providerId} avatar={assistant.avatar} working={working} robotState={welcomeAvatarState(waitingWelcome)} size="xl" welcome />
    {waitingWelcome.question?.profileSetup && waitingWelcome.state !== "starting"
      ? <AssistantProfileSetupCard accountId={assistant.accountId} welcome={waitingWelcome}
          animateIntro={animateIntro} columnRef={welcomeColumnRef} busy={welcomePreparation.isLoading} onRetry={retryWelcome} />
      : <AssistantWelcomeCard welcome={waitingWelcome} busy={welcomeResponse.isLoading || welcomePreparation.isLoading}
          onAnswer={answerWelcome} onRetry={retryWelcome} />}
  </div>;
  const transcript = chatRunId && <div className="min-h-0 flex-1 overflow-hidden">
    {belongs ? <WorkspaceEvents appearance="assistant" assistant={assistant} hideTurnChanges hasPendingUserInput={!!approval} mode={run?.mode ?? "work"} runs={visibleRun ? [visibleRun] : []} activeTab={chatRunId} currentEvents={events} currentWorkspace={workspace ?? null} eventsEndRef={eventsEndRef} history={history} issueTabs={[]} turns={turns} variant={variant} onSuggestionSelect={archived ? undefined : setMessage} onFollowUpAnchorChange={onFollowUpAnchorChange} floatingChat={expanded} /> : <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-6 text-sm text-primary-500">
      {runProblem ? <>
        <p role="alert" className="text-danger">{runProblem}</p>
        {runError ? <Button variant="ghost" disabled={loadingRun} onClick={() => void refreshRun()}>Retry</Button>
          : <Button variant="ghost" onClick={onOpenChats}>View chats</Button>}
      </> : <p role="status">Loading conversation…</p>}
    </div>}
  </div>;
  const composerSlot = !archived && (!waitingWelcome || waitingWelcome.state === "skipped") &&
    <ComposerSlot request={approval} onRespond={respond} variant={variant}>{composer}</ComposerSlot>;
  const title = visibleRun?.title?.trim() || assistant.name;
  const showDetails = () => setChatMode("details");
  const floatingChat = expanded && chatVisible && browser.chatHost && (inBrowserWindow || !browser.nativeOverlay)
    ? createPortal(
      <div className="pointer-events-none absolute inset-0" style={mateStyle}>
        <FloatingChatOverlay title={title} activity={run?.status === "running" || run?.status === "queued" ? run.status : null}
          mode={chatMode} onShowDetails={showDetails} onMinimize={() => setChatMode("icon")}
          onComposerHeightChange={inBrowserWindow ? height => { void window.api.browserChat.postAction({ type: "composerHeight", height }); } : undefined}
          beforeComposer={failureNotice}
          composer={composerSlot || (chatMode === "input" && <Button onClick={showDetails}>{title}</Button>)}>
          {welcomeCard ? <div className="min-h-0 flex-1 overflow-y-auto p-4">{welcomeCard}</div> : transcript}
        </FloatingChatOverlay>
      </div>, browser.chatHost,
    ) : null;
  return <PluginLogoProvider providerId={assistant.providerId}>
    <AsyncQuestionDialogProvider ownerKey={ownerKey} runId={chatRunId} runStatus={run?.status} turns={turns} events={events} historical={history.historical || archived}>
      {onAvatarState && <ReportAvatarState onChange={onAvatarState} status={belongs ? run?.status : undefined}
        hasApproval={!!approval} historical={history.historical || archived || !!run?.isArchived} streamingReply={streamingReply}
        fallback={waitingWelcome ? welcomeAvatarState(waitingWelcome) : chatRunId ? undefined : "idle"} />}
      {!companionOwner && browser.nativeOverlay && !browserWindow && <AssistantBrowserChatHost files={files}
        content={{ assistant, selectedRunId, welcome, ownerKey, draft: message, draftRevision, contextItems: context.items,
          pendingMessage: pending?.message ?? null, submitting: busy, failure }}
        onSubmit={input => { void submit(undefined, undefined, input); }} onSelectRun={onSelectRun} onOpenChats={onOpenChats} onOpenDetails={onOpenDetails} />}
      {expanded ? floatingChat : <div className="relative flex min-h-0 flex-1 flex-col text-primary-900 dark:text-primary-100" style={mateStyle}>
        {waitingWelcome ? <div className={`flex min-h-0 flex-1 flex-col justify-end gap-6 overflow-y-auto py-8 ${CONTENT_COLUMN_GUTTER}`}>
          {welcomeCard}
          {waitingWelcome.state === "skipped" ? <div className="w-full">{failureNotice}{composer}</div> : failureNotice}
        </div> : !chatRunId ? <div className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto py-10 ${CONTENT_COLUMN_GUTTER}`}>
          <div className="text-center">
            <AssistantMonogram name={assistant.name} providerId={assistant.providerId} avatar={assistant.avatar} working={working} size="lg" welcome />
            <h1 className="text-2xl font-medium" aria-label={welcomeName ? assistant.name : undefined}>{welcomeName ?? assistant.name}</h1>
            <Text as="p" tone="subtle" className="mx-auto mt-2 max-w-md">{assistant.description || "How can I help?"}</Text>
          </div>
          <div className="relative w-full">
            {failure && <div className="absolute inset-x-0 bottom-full z-10 mx-auto max-w-210 rounded-xl bg-primary dark:bg-primary-950">{failureNotice}</div>}
            {composer}
          </div>
        </div> : <>
          {transcript}
          {!archived && <div className={`shrink-0 ${CONTENT_COLUMN_GUTTER}`}>
            {failureNotice}
            {composerSlot}
          </div>}
        </>}
      </div>}
    </AsyncQuestionDialogProvider>
  </PluginLogoProvider>;
}

function welcomeAvatarState(welcome: AssistantWelcome): AssistantAvatarState {
  if (welcome.state === "failed") return "failed";
  if (welcome.state === "starting") return "queued";
  if (welcome.state === "generating") return "thinking";
  if (welcome.state === "ready" && welcome.question && !welcome.question.profileSetup?.saved) return "waiting";
  return "idle";
}

function ReportAvatarState({ status, fallback, hasApproval, historical, streamingReply, onChange }: {
  status?: RunStatus;
  fallback?: AssistantAvatarState;
  hasApproval: boolean;
  historical: boolean;
  streamingReply: boolean;
  onChange(state: AssistantAvatarState | undefined): void;
}) {
  const questions = useAsyncQuestionDialog();
  const active = status === "queued" || status === "running";
  const needsAnswer = !historical && (!!questions?.dialog || (!active && !!questions?.pending && !questions.pending.checking));
  const observedRun = useRef(false);
  useEffect(() => () => onChange(undefined), [onChange]);
  useEffect(() => {
    if (historical || !status || status === "canceled") observedRun.current = false;
    else if (active) observedRun.current = true;
    const state = historical ? "idle" : status ? conversationAvatarState({
      status, awaitingInput: hasApproval || needsAnswer, streamingReply, observedRun: observedRun.current,
    }) : fallback;
    onChange(state);
    if (state === "done") {
      const timer = window.setTimeout(() => {
        observedRun.current = false;
        onChange("idle");
      }, 1680);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [status, fallback, active, historical, hasApproval, needsAnswer, streamingReply, onChange]);
  return null;
}
