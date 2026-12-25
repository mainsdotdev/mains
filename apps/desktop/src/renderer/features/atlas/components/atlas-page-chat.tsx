import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Muted,
  SendButton,
  Text,
  Textarea,
  toast,
} from "@/components/ui";
import {
  ActiveSpaceOverrideProvider,
  useActiveSpace,
} from "@/hooks/use-active-space";
import { ComposerOwnerContext, CompanionContext } from "@/hooks/pane-context";
import { store } from "@/lib/redux";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { useAbortRunMutation, useListRecentRunsQuery, type Run, type Space } from "@/lib/redux/api";
import {
  setComposerContextKey,
  setContextItemsForKey,
} from "@/lib/redux/slices/workspaceSlice";
import {
  updateAtlasPageChat,
  type AtlasPageChatState,
} from "@/lib/redux/slices/atlasSlice";
import { useGetProvidersByKindQuery } from "@/lib/redux/api/providersApi";
import ComposerProviderList from "@/features/workspace/components/composer-provider-list";
import { moveDraftAttachments } from "@/features/workspace/lib/move-draft-attachments";
import { conversationSettingsFrom } from "@mains/contracts/run-settings";
import { handoffProviderSpaces, handoffRun, supportsHandoff, type ComposerHandoff } from "@/features/workspace/lib/run-handoff";
import { getProviderVariantById } from "@/lib/provider-variants";
import { getTransport } from "@/lib/transport";
import { FloatingChatOverlay } from "@/features/workspace/components/floating-chat-overlay";
import { ComposerSendTargetSelect } from "@/features/workspace/components/composer-send-target-select";
import { WorkspaceInput } from "@/features/workspace/components/workspace-input";
import { WorkspaceEvents } from "@/features/workspace/components/workspace-events";
import { AsyncQuestionDialogProvider, ComposerSlot } from "@/features/workspace/components/tools/async-question-dialog";
import { PluginLogoProvider } from "@/features/workspace/hooks/use-plugin-logos";
import { useConversationSettings } from "@/features/workspace/hooks/use-conversation-settings";
import {
  useTransientUploads,
  getTransientUploadsForOwner,
  setTransientUploadsForOwner,
} from "@/features/workspace/hooks/use-transient-uploads";
import { useSentPrompts } from "@/features/workspace/hooks/use-sent-prompts";
import { useWorkspaceRuns } from "@/features/workspace/hooks/use-workspace-runs";
import { createUploadSubmission } from "@/features/workspace/lib/document-lifecycle";
import { useToolApproval } from "@/features/workspace/hooks/use-tool-approval";
import {
  composerAnnotationPrompt,
  hasComposerMessage,
} from "@/features/workspace/lib/composer-message";
import type { ContextItem } from "@/features/workspace/lib/composer-context";
import { serializeAttachments } from "@/features/workspace/lib/run-helpers";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import { useAtlasOwnerKey } from "../hooks/use-atlas-tabs";
import { atlasError } from "../hooks/use-save-to-atlas";

const EMPTY_CHAT: AtlasPageChatState = {
  runId: null,
  spaceId: null,
  draft: "",
  mode: "input",
};
function pageComposerKey(backendId: string | null, accountId: string, pageId: string, spaceId: string) {
  return JSON.stringify([backendId ?? "local", "atlas-page", accountId, pageId, spaceId]);
}

const EMPTY_CONTEXT: ContextItem[] = [];
const EMPTY_RUNS: Run[] = [];
const LOCAL_SELECTION = { selection: "local" } as const;
const NO_WORKSPACES: readonly string[] = [];

interface AtlasPageChatProps {
  accountId: string;
  id: string;
  title: string;
  collectionId: string | null;
  disabled: boolean;
  beforeSend: () => Promise<boolean>;
}
interface ChatPanelProps {
  title: string;
  titleControl?: ReactNode;
  state: AtlasPageChatState;
  update: (patch: Partial<AtlasPageChatState>) => void;
  activity?: "running" | "queued" | null;
  composer: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}

export function AtlasPageChat(props: AtlasPageChatProps) {
  const ownerKey = useAtlasOwnerKey(props.accountId);
  const dispatch = useAppDispatch();
  const state = useAppSelector(
    (store) => store.atlas.byOwner[ownerKey]?.chats[props.id] ?? EMPTY_CHAT,
  );
  const { activeSpace, allSpaces, isLoaded } = useActiveSpace();
  const { data: providers, isLoading: loadingProviders, error: providerError } = useGetProvidersByKindQuery("agent_runtime");
  // Existing Page chats retain their original profile even after it is turned off.
  const profiles = useMemo(() => allSpaces.filter((space) =>
    space.accountId === props.accountId && getProviderVariantById(space.providerId)?.supportsAtlas),
  [allSpaces, props.accountId]);
  const choices = useMemo(() => profiles.filter((space) => !space.isArchived &&
    providers?.some((provider) => provider.id === space.providerId && provider.isEnabled)),
  [profiles, providers]);
  const pageChats = useListRecentRunsQuery({
    accountId: props.accountId, mode: "work", atlasPageId: props.id, limit: 100,
  }, { pollingInterval: 5000, refetchOnMountOrArgChange: true });
  const savedRuns = (pageChats.currentData ?? EMPTY_RUNS).filter((run) =>
    profiles.some((space) => space.id === run.spaceId && space.providerId === run.providerId));
  // A Page restores its own conversation across agents. An explicit New page chat
  // has a Space but no run, and must survive list refreshes and tab changes.
  const selected = state.runId ? savedRuns.find((run) => run.id === state.runId)
    : !state.spaceId ? savedRuns[0] : undefined;
  // The recent list can still describe the previous provider after a handoff.
  const requested = (state.runId ? profiles : choices).find((space) => space.id === state.spaceId)
    ?? profiles.find((space) => space.id === selected?.spaceId);
  const profile = requested ?? choices.find((space) => space.id === activeSpace?.id) ?? choices[0];
  const requestedRunId = requested ? selected?.id ?? state.runId : null;
  const space = useMemo(() => profile && { ...profile, mode: "work" as const }, [profile]);
  const discoveringChats = pageChats.currentData === undefined;
  const update = useCallback(
    (patch: Partial<AtlasPageChatState>) => {
      dispatch(updateAtlasPageChat({ ownerKey, id: props.id, patch }));
    },
    [dispatch, ownerKey, props.id],
  );
  useEffect(() => {
    if (discoveringChats || !space || pageChats.error ||
        (state.spaceId === space.id && state.runId === requestedRunId)) return;
    update({ runId: requestedRunId, spaceId: space.id });
  }, [discoveringChats, space, pageChats.error, state.spaceId, state.runId, requestedRunId, update]);

  if (!space && (!isLoaded || loadingProviders)) return null;
  if (!space)
    return (
      <AtlasChatPanel
        title={props.title}
        state={state}
        update={update}
        composer={
          <div className="flex min-h-12 items-center gap-2 px-4 py-2">
            <Textarea
              variant="bare"
              aria-label="Page instruction"
              rows={1}
              value={state.draft}
              disabled
              placeholder="Page chat unavailable"
              className="min-w-0 flex-1 resize-none bg-transparent text-sm"
            />
            <SendButton
              disabled
              loading={false}
              onSubmit={() => {}}
              label="Send page instruction"
            />
          </div>
        }
      >
        <Muted className="p-5">
          {providerError ? "Could not load page chat providers." : "Enable Claude or Codex to chat about this page."}
        </Muted>
      </AtlasChatPanel>
    );
  return (
    <ActiveSpaceOverrideProvider space={space}>
      <AtlasWorkingChat
        key={`${ownerKey}:${props.id}`}
        {...props}
        ownerKey={ownerKey}
        state={state}
        update={update}
        space={space}
        profiles={profiles}
        choices={choices}
        savedRuns={savedRuns}
        requestedRunId={requestedRunId}
        discoveringChats={discoveringChats}
        chatError={pageChats.error}
      />
    </ActiveSpaceOverrideProvider>
  );
}

function AtlasWorkingChat({
  ownerKey,
  state,
  update,
  space,
  profiles,
  choices,
  savedRuns,
  requestedRunId,
  discoveringChats,
  chatError,
  ...page
}: AtlasPageChatProps & {
  ownerKey: string;
  state: AtlasPageChatState;
  update: ChatPanelProps["update"];
  space: Space;
  profiles: Space[];
  choices: Space[];
  savedRuns: Run[];
  requestedRunId: string | null;
  discoveringChats: boolean;
  chatError: unknown;
}) {
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const companion = useContext(CompanionContext);
  const composerKey = pageComposerKey(backendId, page.accountId, page.id, space.id);
  // Use the common composer's ownership seam, so mentions and captures stay
  // with this Page and never replace another workspace's unsent context.
  useLayoutEffect(() => {
    if (companion) return;
    const previousKey = store.getState().workspace.composerContextKey;
    dispatch(setComposerContextKey(composerKey));
    return () => {
      if (store.getState().workspace.composerContextKey === composerKey)
        dispatch(setComposerContextKey(previousKey));
    };
  }, [companion, dispatch, composerKey]);
  const contextItems = useAppSelector((state) =>
    state.workspace.composerContextKey === composerKey
      ? state.workspace.contextItems
      : (state.workspace.contextItemsByKey[composerKey] ?? EMPTY_CONTEXT),
  );
  const [files, setFiles] = useTransientUploads(composerKey);
  // Follow an existing run by ID across providers without clearing its transcript.
  const ws = useWorkspaceRuns(
    undefined,
    requestedRunId ? undefined : space.providerId,
    "work",
    requestedRunId ?? undefined,
    NO_WORKSPACES,
    LOCAL_SELECTION,
  );
  const activeRun = ws.activeRun?.id === requestedRunId && ws.activeRun.mode === "work"
    && ws.activeRun.configSnapshot?.atlasPageId === page.id ? ws.activeRun : undefined;
  const runId = activeRun?.id ?? null;
  const sentPrompts = useSentPrompts(ws.currentEvents, runId, ws.history?.historical);
  const runKey = requestedRunId ? runOwnerKey(backendId, requestedRunId) : null;
  const handingOff = useAppSelector((state) => !!runKey && !!state.workspace.pendingRunHandoffs[runKey]);
  const hasQueue = useAppSelector((state) => !!runKey && !!state.runQueue?.byOwner[runKey]?.messages.length);
  const providerInactive = !choices.some((item) => item.id === space.id);
  const runSpace = activeRun && profiles.find((item) =>
    item.id === activeRun.spaceId && item.providerId === activeRun.providerId);
  const switchingSpace = !!activeRun && runSpace?.id !== space.id;
  const conversation = useConversationSettings({
    backendId,
    providerId: space.providerId,
    providerInactive,
    ownerKey: runId ? runOwnerKey(backendId, runId) : composerKey,
    runId,
    run: activeRun,
    draftModel: space.model,
    latestModel: [...ws.currentTurns].reverse().find((turn) => turn.model)
      ?.model,
    loadingRun: !!requestedRunId && !ws.runsLoaded,
  });
  const { pendingApprovals, respond } = useToolApproval(ws.runs);
  const approval = pendingApprovals.find(
    (item) => item.runId === ws.activeRunId,
  );
  const [abortRun] = useAbortRunMutation();
  const [preparing, setPreparing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const pending = useRef(false);
  const variant = getProviderVariantById(space.providerId)?.variant ?? "codex";
  const activity =
    activeRun?.status === "running" || activeRun?.status === "queued"
      ? activeRun.status
      : null;
  const submitting = preparing || ws.isLoading;
  const unavailable = page.disabled || !ws.runsLoaded || discoveringChats || !!chatError || handingOff || switchingSpace;
  const canHandoff = !!activeRun && supportsHandoff(activeRun);
  const providerSpaces = canHandoff ? handoffProviderSpaces(choices, "work", space.id, space.providerId) : choices;
  const providerDisabled = unavailable || submitting || !!activity || stopping || !!approval || hasQueue;
  // A handoff initiated outside this overlay also changes the Page's local Space.
  useLayoutEffect(() => {
    if (switchingSpace && runSpace && !handingOff) update({ spaceId: runSpace.id });
  }, [switchingSpace, runSpace, handingOff, update]);
  const approvalId = approval?.requestId;
  useEffect(() => {
    if (approvalId) update({ mode: "details" });
  }, [approvalId, update]);

  const submit = async (handoff?: ComposerHandoff) => {
    const destination = handoff && providerSpaces.find((item) => item.id === handoff.targetSpaceId);
    if (handoff && (!providerInactive || !canHandoff || providerDisabled || !destination)) return;
    if (
      pending.current ||
      submitting ||
      activity ||
      unavailable ||
      (providerInactive && !handoff) ||
      !conversation.ready ||
      !hasComposerMessage(state.draft, files.length, contextItems)
    )
      return;
    pending.current = true;
    setPreparing(true);
    const transport = getTransport();
    const intent = conversation.beginSettingsIntent(destination?.providerId);
    let settings = conversation.settings;
    let nextComposerKey: string | undefined;
    const uploadSubmission = createUploadSubmission(files);
    const submittedFiles = uploadSubmission.files;
    const submittedContext = contextItems;
    try {
      const instruction =
        state.draft.trim() ||
        composerAnnotationPrompt(submittedContext) ||
        "Use the attached context to work on this page.";
      if (!(await page.beforeSend()) || getTransport() !== transport) return;
      const uploads = submittedFiles.length
        ? await serializeAttachments(submittedFiles)
        : undefined;
      if (getTransport() !== transport) return;
      if (handoff && activeRun && destination) {
        const updated = await dispatch(handoffRun(activeRun, destination.id, handoff.selection));
        if (!updated || getTransport() !== transport) return;
        ws.setRuns((current) => current.map((run) => run.id === updated.id ? updated : run));
        nextComposerKey = pageComposerKey(backendId, page.accountId, page.id, destination.id);
        update({ spaceId: destination.id });
        const targetSettings = conversationSettingsFrom(updated.configSnapshot);
        if (!targetSettings || targetSettings.model !== handoff.selection.model || updated.providerId !== destination.providerId) {
          throw new Error("The selected model is unavailable. Choose a model and send again.");
        }
        settings = targetSettings;
      }
      update({ mode: "details" });
      const accepted = runId
        ? await ws.continueRun(
            runId,
            instruction,
            settings.model,
            uploads,
            submittedContext,
            undefined,
            settings,
            undefined,
            page.id,
          )
        : await ws.executeRun(
            instruction,
            undefined,
            space.providerId,
            settings.model,
            uploads,
            submittedContext,
            page.collectionId,
            undefined,
            settings,
            undefined,
            page.id,
          );
      if (!accepted) return;
      conversation.rememberSettings(settings, intent, destination?.providerId);
      if (!runId && typeof accepted === "string") {
        await conversation.saveDraftSettingsToRun(accepted, settings);
        update({ runId: accepted, spaceId: space.id });
      }
      // Only clear the submitted draft. The user may have opened another Page
      // or added more context while the backend was accepting this message.
      if (
        store.getState().atlas.byOwner[ownerKey]?.chats[page.id]?.draft ===
        state.draft
      )
        update({ draft: "" });
      setTransientUploadsForOwner(
        composerKey,
        uploadSubmission.accept(getTransientUploadsForOwner(composerKey)),
      );
      const workspace = store.getState().workspace;
      const latestContext =
        workspace.composerContextKey === composerKey
          ? workspace.contextItems
          : (workspace.contextItemsByKey[composerKey] ?? EMPTY_CONTEXT);
      dispatch(
        setContextItemsForKey({
          key: composerKey,
          items: latestContext.filter(
            (item) => !submittedContext.includes(item),
          ),
        }),
      );
    } catch (error) {
      toast.error(atlasError(error));
    } finally {
      // A failed send retains its files. After acceptance only newer files follow the chat.
      if (nextComposerKey) dispatch(moveDraftAttachments(composerKey, nextComposerKey));
      uploadSubmission.close();
      pending.current = false;
      setPreparing(false);
    }
  };
  const stop = async () => {
    if (!activeRun || stopping) return;
    setStopping(true);
    try {
      await abortRun(activeRun.id).unwrap();
    } catch (error) {
      toast.error(atlasError(error));
    } finally {
      setStopping(false);
    }
  };
  const selectChat = (selectedId: string | null) => {
    if (pending.current || submitting || handingOff || selectedId === requestedRunId) return;
    if (selectedId && !savedRuns.some((run) => run.id === selectedId) && selectedId !== runId) return;
    const target = savedRuns.find((run) => run.id === selectedId);
    update({ runId: selectedId, spaceId: target?.spaceId ?? space.id, mode: "details" });
  };
  const changeProvider = async (spaceId: string) => {
    if (pending.current || providerInactive || providerDisabled || spaceId === space.id ||
        !providerSpaces.some((item) => item.id === spaceId)) return;
    pending.current = true;
    try {
      if (requestedRunId) {
        if (!activeRun || !canHandoff) return;
        const updated = await dispatch(handoffRun(activeRun, spaceId));
        if (!updated || updated.id !== requestedRunId || updated.spaceId !== spaceId ||
            store.getState().atlas.byOwner[ownerKey]?.chats[page.id]?.runId !== requestedRunId) return;
        ws.setRuns((current) => current.map((run) => run.id === updated.id ? updated : run));
      }
      dispatch(moveDraftAttachments(composerKey, pageComposerKey(backendId, page.accountId, page.id, spaceId)));
      update({ spaceId, runId: requestedRunId });
    } finally {
      pending.current = false;
    }
  };
  const selectableRuns = runId && activeRun && !savedRuns.some((run) => run.id === runId)
    ? [activeRun, ...savedRuns]
    : savedRuns;
  const chatOptions = [
    { runId: null, label: "New page chat" },
    ...selectableRuns.map((run) => ({
      runId: run.id,
      label: run.title?.trim() || run.goal?.trim() || "Untitled chat",
    })),
  ];

  return (
    <ComposerOwnerContext.Provider value={companion ? composerKey : undefined}>
    <PluginLogoProvider providerId={space.providerId}>
    <AsyncQuestionDialogProvider ownerKey={runOwnerKey(backendId, runId ?? "new")}
      runId={runId} runStatus={ws.activeRun?.status} turns={ws.currentTurns}
      events={ws.currentEvents} historical={ws.history?.historical}>
      <AtlasChatPanel
        title={page.title}
        titleControl={
          <ComposerSendTargetSelect
            key={state.mode}
            variant="title"
            target={{
              runId: requestedRunId,
              label: chatOptions.find((option) => option.runId === requestedRunId)?.label ?? page.title,
              options: chatOptions,
            }}
            onChange={selectChat}
            disabled={submitting || handingOff || discoveringChats || !!chatError || (!!requestedRunId && !ws.runsLoaded)}
          />
        }
        state={state}
        update={update}
        activity={activity}
        composer={
          <ComposerSlot request={approval} onRespond={respond} variant={variant} maxHeight="30dvh" dialogClassName="px-3 pb-2">
          <WorkspaceInput
            providerInactive={providerInactive}
            handoffTargets={providerInactive && canHandoff ? { spaces: providerSpaces, disabled: providerDisabled } : undefined}
            renderProviders={!providerInactive && providerSpaces.length > 0 && (!requestedRunId || canHandoff) ? () => (
              <ComposerProviderList spaces={providerSpaces} activeSpaceId={space.id}
                handoff={canHandoff} disabled={providerDisabled}
                onSpaceChange={(spaceId) => void changeProvider(spaceId)} />
            ) : undefined}
            goal={state.draft}
            onGoalChange={(draft) => update({ draft })}
            sentPrompts={sentPrompts}
            onSubmit={(_, options) => void submit(options?.handoff)}
            activeRun={activeRun}
            canResume={!!runId}
            isLoading={submitting}
            disabled={unavailable || preparing}
            providerId={space.providerId}
            selectedModel={conversation.settings.model}
            onModelChange={conversation.changeModel}
            settingsConfig={conversation.settings.config}
            onSettingsConfigChange={conversation.changeConfig}
            settingsReady={conversation.ready && !handingOff && !switchingSpace}
            uploadedFiles={files}
            onUploadedFilesChange={setFiles}
            onStop={() => void stop()}
            layout="floating"
            floatingChatMode={state.mode}
            floatingAutoFocus={!runId && state.mode === "details"}
            onFloatingFocus={() => {
              if (state.mode === "input") update({ mode: "details" });
            }}
            placeholder="Work with this page…"
            inputLabel="Page instruction"
            sendLabel="Send page instruction"
          />
          </ComposerSlot>
        }

      >
        {!!chatError && (
          <Text role="alert" size="xs" className="px-4 pt-3">
            {atlasError(chatError)}
          </Text>
        )}
        {ws.error && (
          <Text role="alert" size="xs" className="px-4 pt-3">
            {ws.error}
          </Text>
        )}
        {(activeRun || submitting) && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <WorkspaceEvents
              runs={ws.runs}
              activeTab={ws.activeRunId ?? "new-run"}
              currentEvents={ws.currentEvents}
              turns={ws.currentTurns}
              history={ws.history}
              currentWorkspace={null}
              issueTabs={[]}
              eventsEndRef={ws.eventsEndRef as RefObject<HTMLDivElement>}
              isSubmitting={submitting}
              variant={variant}
              floatingChat
            />
          </div>
        )}
      </AtlasChatPanel>
    </AsyncQuestionDialogProvider>
    </PluginLogoProvider>
    </ComposerOwnerContext.Provider>
  );
}

function AtlasChatPanel({
  title,
  titleControl,
  state,
  update,
  activity = null,
  composer,
  actions,
  children,
}: ChatPanelProps) {
  return (
    <div className="pointer-events-none absolute inset-0 z-(--z-overlay)">
      <FloatingChatOverlay
        title={title || "Untitled page"}
        titleControl={titleControl}
        iconTooltip={`Work with ${title || "this page"}`}
        activity={activity}
        mode={state.mode}
        onShowDetails={() => update({ mode: "details" })}
        onMinimize={() => update({ mode: "icon" })}
        actions={actions}
        composer={composer}
      >
        {children}
      </FloatingChatOverlay>
    </div>
  );
}
