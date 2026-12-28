import { useContext, useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Muted, Text, Tooltip, toast } from "@/components/ui";
import { chatLabel } from "@/components/layout/sidebar/chat-item";
import { EditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import type { WorkspaceChatPane } from "@/components/layout/split/layout";
import { ActiveSpaceOverrideProvider, useActiveSpace } from "@/hooks/use-active-space";
import type { FollowUpAnchor } from "./follow-up-suggestion";
import { ComposerOwnerContext } from "@/hooks/pane-context";
import { getProviderVariantById } from "@/lib/provider-variants";
import { useAbortRunMutation } from "@/lib/redux/api";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useWorkspacePage } from "../hooks/use-workspace-page";
import { useToolApproval } from "../hooks/use-tool-approval";
import { useVoiceChatPresence } from "../hooks/use-voice-chat-presence";
import { PluginLogoProvider } from "../hooks/use-plugin-logos";
import { usePlanApproval } from "../hooks/use-plan-approval";
import { addComposerUploads } from "../lib/composer-uploads";
import { CENTERED_COMPOSER_COLUMN, CONTENT_COLUMN_GUTTER } from "../lib/content-column";
import { supportsHandoff } from "../lib/run-handoff";
import ComposerProviderList from "./composer-provider-list";
import { RunProviderIcons } from "./run-provider-icons";
import { WorkspaceEmptyState } from "./workspace-empty-state";
import { WorkspaceEvents } from "./workspace-events";
import { WorkspaceInput } from "./workspace-input";
import { SessionPanel } from "./session-panel/session-panel";
import { useSessionProject } from "./session-panel/use-session-project";
import { useRunningServerSessions } from "./session-panel/use-running-server-sessions";
import { AsyncQuestionDialogProvider, ComposerSlot } from "./tools/async-question-dialog";

interface Props {
  pane: WorkspaceChatPane;
  accountId: string;
  visible: boolean;
  onTitle(title: string): void;
  selectRun(runId: string): void;
  selectSpace(spaceId: string): void;
  isCurrent(accountId?: string): boolean;
  onDraftBusy(busy: boolean): void;
}

export function WorkspaceChatCompanion(props: Props) {
  const { allSpaces, draftSpace, isLoaded } = useActiveSpace();
  const profile = allSpaces.find(space => space.id === props.pane.spaceId) ?? draftSpace;
  if (!isLoaded) return <Muted className="p-4">Opening chat…</Muted>;
  if (!profile || profile.accountId !== props.accountId) return <Muted className="p-4">No agent is available.</Muted>;
  return <ActiveSpaceOverrideProvider space={profile.mode === "developer" ? profile : { ...profile, mode: "developer" }}>
    <WorkspaceChatContent {...props} providerId={profile.providerId} />
  </ActiveSpaceOverrideProvider>;
}

function WorkspaceChatContent({ pane, accountId, onTitle, selectRun, selectSpace, isCurrent, onDraftBusy, providerId, visible }: Props & { providerId: string }) {
  const ws = useWorkspacePage(providerId, false, undefined, { pane, selectRun, selectSpace, isCurrent, onDraftBusy });
  const host = useContext(EditorToolbarHost);
  const sideChat = !!(pane.sideChatParentId || ws.activeRun?.sideChatParentId);
  const project = useSessionProject(visible && !sideChat ? ws.currentWorkspace ?? undefined : undefined);
  const servers = useRunningServerSessions(visible && !sideChat, pane.workspaceId);
  const [abort] = useAbortRunMutation();
  const { pendingApprovals, respond } = useToolApproval(ws.runs);
  const run = ws.activeRun;
  const provider = getProviderVariantById(ws.contextParts.providerId);
  const title = run ? chatLabel({ title: run.title ?? null, goal: run.goal }) : pane.title;
  useEffect(() => onTitle(title), [onTitle, title]);
  useVoiceChatPresence(visible && run?.providerId === "codex" ? run.id : null);
  const approval = pendingApprovals.find(item => item.runId === run?.id);
  const { blockingApproval, planApproval, apply, dismiss, revise } = usePlanApproval({
    ws, approval, accountId, planExit: provider?.planExit,
  });
  const [followUpAnchor, setFollowUpAnchor] = useState<FollowUpAnchor | null>(null);
  if (!provider || !ws.currentWorkspace || ws.currentWorkspace.isArchived || ws.currentWorkspace.isReplica) {
    return <Muted className="p-4">Workspace chat unavailable.</Muted>;
  }
  if (pane.runId && !run) {
    return <Muted className="p-4">{ws.runsLoaded ? "Chat unavailable." : "Opening chat…"}</Muted>;
  }
  const canChooseProvider = !sideChat && ws.providerSpaces.length > 0 && (!run || supportsHandoff(run));
  const providerDisabled = ws.isLoading || ws.handoffDisabled || run?.status === "running" || run?.status === "queued";
  const showTranscript = !!run || ws.isSubmitting;
  return <ComposerOwnerContext.Provider value={ws.ownerKey}>
    {host && createPortal(<Text as="span" size="s" weight="medium" className="flex min-w-0 select-none items-center gap-1.5 px-2">
      <RunProviderIcons provider={provider} />
      <span className="truncate" title={title}>{title}</span>
      {sideChat && (
        <Tooltip position="bottom" constrainToViewport className="max-w-60 whitespace-normal"
          content="You can ask questions here. The agent can read project files without changing them.">
          <Text as="span" size="xs" tone="faint" className="shrink-0">No file edits</Text>
        </Tooltip>
      )}
    </Text>, host)}
    <PluginLogoProvider providerId={provider.providerId}>
      <AsyncQuestionDialogProvider ownerKey={ws.ownerKey} runId={ws.activeRunId} runStatus={run?.status}
        turns={ws.currentTurns} events={ws.currentEvents} historical={ws.history.historical}>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          onDragOver={event => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.stopPropagation();
            addComposerUploads(event.dataTransfer.files, ws.uploadedFiles, ws.setUploadedFiles);
          }}>
          {showTranscript && <div className="min-h-0 flex-1 overflow-hidden">
            <WorkspaceEvents runs={ws.runs} activeTab={ws.activeTab} currentEvents={ws.currentEvents}
              isSubmitting={ws.isSubmitting} currentWorkspace={ws.currentWorkspace} eventsEndRef={ws.eventsEndRef as RefObject<HTMLDivElement>}
              history={ws.history} issueTabs={[]} turns={ws.currentTurns} variant={provider.variant}
              onSuggestionSelect={provider.enableSuggestions ? ws.setGoal : undefined}
              onFollowUpAnchorChange={!ws.history.historical && !planApproval ? setFollowUpAnchor : undefined}
              onApplyPlan={apply} onDismissPlan={dismiss} onRevisePlan={revise} pendingPlanApprovalId={planApproval?.requestId}
              hasPendingUserInput={!!blockingApproval} />
          </div>}
          <div className={showTranscript ? CONTENT_COLUMN_GUTTER : `flex-1 ${CENTERED_COMPOSER_COLUMN}`}>
            {!showTranscript && <WorkspaceEmptyState />}
            <ComposerSlot request={blockingApproval} onRespond={respond} variant={provider.variant}>
              <WorkspaceInput mode={sideChat ? "chat" : undefined} allowVoice={!sideChat} showGoalButton={!sideChat}
                goal={ws.goal} onGoalChange={ws.setGoal} sentPrompts={ws.sentPrompts} onSubmit={async (message, options) => {
                try { await ws.handleExecute(message, options); }
                catch (error) {
                  if (isCurrent()) toast.error(extractErrorMessage(error, "Could not send the message."));
                }
              }}
                onCreateVoiceConversation={ws.handleCreateVoiceConversation} isLoading={ws.isLoading} activeRun={run}
                canResume={ws.canResume} providerId={provider.providerId}
                providerInactive={ws.providerInactive}
                renderProviders={canChooseProvider && (!ws.providerInactive || !run) ? () => (
                  <ComposerProviderList spaces={ws.providerSpaces} activeSpaceId={ws.contextParts.spaceId}
                    disabled={providerDisabled} handoff={!!run} onSpaceChange={run ? ws.handleHandoff : ws.handleDraftSpaceChange} />
                ) : undefined}
                handoffTargets={ws.providerInactive && run && canChooseProvider ? { spaces: ws.providerSpaces, disabled: providerDisabled } : undefined}
                selectedModel={ws.selectedModel} onModelChange={ws.handleModelChange}
                workspacePath={ws.currentWorkspace.rootPath} settingsConfig={ws.conversationSettings.config}
                settingsReady={ws.conversationSettingsReady} onSettingsConfigChange={ws.handleSettingsConfigChange}
                uploadedFiles={ws.uploadedFiles} onUploadedFilesChange={ws.setUploadedFiles}
                additionalDirectories={sideChat ? undefined : ws.additionalDirectories}
                onAdditionalDirectoriesChange={sideChat ? undefined : ws.setAdditionalDirectories}
                onStop={() => { if (run) void abort(run.id); }} runQueue={ws.runQueue}
                isNewRunTabActive={ws.showNewRunTab} layout={showTranscript ? undefined : "centered"}
                followUpAnchor={followUpAnchor}
                followUpTurn={provider.supportsFollowUpSuggestions && !ws.history.historical && !planApproval ? ws.currentTurns.at(-1) : undefined} />
            </ComposerSlot>
          </div>
          {visible && !sideChat && <div className="pointer-events-none absolute inset-0">
            <SessionPanel inCompanionPane allowSessionDetails providerId={provider.providerId}
              runId={run?.id ?? null} project={project} serverSessions={servers} />
          </div>}
        </div>
      </AsyncQuestionDialogProvider>
    </PluginLogoProvider>
  </ComposerOwnerContext.Provider>;
}
