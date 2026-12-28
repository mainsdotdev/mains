import { openUserDecisions } from "./user-decision-runtime";
import { runSessionRegistry } from "./run-session-registry";
import type { RunTarget } from "@mains/contracts/runs";
import type { PlanDecisionPayload } from "@mains/contracts/plan-decision";
import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import { ok } from "@mains/contracts/service-response";
import type { IpcInvokeContext } from "../../ipc-kit/handler-registry";
import { runsService } from "./runs.service";
import { mobileHandoffTargets } from "./run-handoff";
import { createHistorySync } from "./run-history-sync";
import { runShareService } from "./run-share.service";
import type { ConversationShareTarget, CreateConversationSharePayload } from "@mains/contracts/conversation-share";
import { chatSectionsService } from "./chat-sections.service";
import { ACCOUNT_ID } from "../account/account.constants";
import type { MentionableChatsQuery } from "@mains/contracts/chat-mentions";
import type { MobileCodeChatsQuery } from "@mains/contracts/chat-sections";
import { runForPairedDevice } from "./runs.device-projection";
import { runQueueProjections } from "./run-queue-projection";
import type { PublishRunQueuePayload } from "@mains/contracts/run-queue-projection";
import { emit } from "../../ipc-kit/event-bus";
import type {
  CreateRunPayload,
  UpdateRunPayload,
  CreateRunContextPayload,
  CreateRunArtifactPayload,
  RunStatus,
  StartRunPayload,
  ContinueRunPayload,
  ForkRunPayload,
  ReviewRunPayload,
  ToolApprovalResponse,
  RunExperienceOptions,
  WorkspaceRunListOptions,
  MoveRunToCollectionPayload,
  SetRunPinnedPayload,
} from "./runs.dto";
import { handleToolApprovalResponse } from "./user-input-broker";
import { CHANNELS } from "@mains/contracts/channels";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import type { HandoffInPlacePayload, StartRunHandoffPayload } from "@mains/contracts/run-handoff";
import type { ListRunOutputsPayload, ReadRunOutputPayload, ReadRunAttachmentPayload } from "@mains/contracts/run-outputs";
import type { AnswerAsyncQuestionsPayload, DismissAsyncQuestionsPayload } from "@mains/contracts/async-questions";
import type { CreateRealtimeConversationPayload, RunRealtimeStartPayload, RunRealtimeStopPayload } from "@mains/contracts/realtime";
import type {
  ReadArtifactImagePayload,
  ReadRunHistoryPayload,
  ReadRunHistoryContentPayload,
  ReadAttachmentImagePayload,
  ResolveAttachmentPathPayload,
  ResolveArtifactPathPayload,
  ReadRunTextFilePayload,
  RunSteerPayload,
  RunInputStatusPayload,
  RunCompactContextPayload,
} from "@mains/contracts/runs";

// ─────────────────────────────────────────────────────────────
// IPC Channel Names
// ─────────────────────────────────────────────────────────────
// IPC Handlers
// ─────────────────────────────────────────────────────────────
export function registerRunsIpc(): void {
  runSessionRegistry.open();
  runQueueProjections.clear();
  ipcMain.handle(CHANNELS.runs.publishQueue, handle(async (payload: PublishRunQueuePayload) => {
    if (!await runsService.getRunById(payload?.runId)) throw new Error("Run not found");
    if (runQueueProjections.publish(payload)) emit(CHANNELS.runs.queueChanged, { runId: payload.runId }, { runId: payload.runId });
    return null;
  }));
  ipcMain.handle(CHANNELS.runs.getQueue, handle(async (runId: string) => {
    if (!await runsService.getRunById(runId)) return { queues: [] };
    return { queues: runQueueProjections.read(runId) };
  }));
  openUserDecisions();
  const syncHistory = createHistorySync();
  const getHistory = handle(async (payload: ReadRunHistoryPayload, ctx: IpcInvokeContext) => {
    const page = await runsService.getHistoryPage(payload, ctx.hiddenProviderId);
    return syncHistory(ctx, payload, page);
  });
  ipcMain.handle(CHANNELS.runs.getHistory, (ctx: IpcInvokeContext, payload: ReadRunHistoryPayload) =>
    getHistory(ctx, ctx?.deviceId ? { ...payload, profile: "mobile" } : payload, ctx ?? {}));
  ipcMain.handle(CHANNELS.runs.readHistoryContent, handle((payload: ReadRunHistoryContentPayload) => runsService.readHistoryContent(payload)));
  ipcMain.handle(CHANNELS.runs.getShare, (ctx: IpcInvokeContext, runId: string, includeFiles?: boolean, includeMedia?: boolean) =>
    handle(() => runShareService.read(
      runId, ctx?.hiddenProviderId, includeFiles === true ? runsService.getOutputArtifacts : undefined, includeMedia === true,
    ))(ctx));
  ipcMain.handle(CHANNELS.runs.createShare, (ctx: IpcInvokeContext, payload: CreateConversationSharePayload) =>
    handle(() => runShareService.create(payload, ctx?.hiddenProviderId, runsService.getOutputArtifacts))(ctx));
  ipcMain.handle(CHANNELS.runs.revokeShare, (ctx: IpcInvokeContext, payload: ConversationShareTarget) =>
    handle(() => runShareService.revoke(payload, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.runs.listOutputs, handle((payload: ListRunOutputsPayload) => runsService.listOutputs(payload)));
  ipcMain.handle(CHANNELS.runs.readOutputFile, handle((payload: ReadRunOutputPayload) => runsService.readOutputFile(payload)));
  ipcMain.handle(CHANNELS.runs.createRealtimeConversation, handle((payload: CreateRealtimeConversationPayload) => runsService.createRealtimeConversation(payload)));
  ipcMain.handle(CHANNELS.runs.startRealtime, (ctx: IpcInvokeContext, payload: RunRealtimeStartPayload) =>
    handle(() => runsService.startRealtime(payload, ctx?.deviceId ? {
      deviceId: ctx.deviceId, clientId: ctx.clientId, signal: ctx.connectionSignal,
    } : undefined))(ctx));
  ipcMain.handle(CHANNELS.runs.stopRealtime, (ctx: IpcInvokeContext, payload: RunRealtimeStopPayload) =>
    handle(() => runsService.stopRealtime(payload, ctx?.deviceId))(ctx));
  // Runs
  const getAll = handle((limit?: number, hiddenProviderId?: string) => runsService.getAllRuns(limit, hiddenProviderId));
  ipcMain.handle(CHANNELS.runs.getAll, async (ctx: IpcInvokeContext, limit?: number) => {
    const result = await getAll(ctx, ctx?.deviceId ? Math.min(Math.max(limit ?? 100, 1), 100) : limit, ctx?.hiddenProviderId);
    return ctx?.deviceId && result.success ? ok(result.data.map(runForPairedDevice)) : result;
  });

  ipcMain.handle(
    CHANNELS.runs.listArchived,
    (ctx: IpcInvokeContext) => handle(() => runsService.listArchivedRuns(ctx?.hiddenProviderId))(ctx),
  );

  const listActive = handle((hiddenProviderId?: string) => runsService.listActiveRuns(hiddenProviderId));
  ipcMain.handle(CHANNELS.runs.listActive, async (ctx: IpcInvokeContext) => {
    const result = await listActive(ctx, ctx?.hiddenProviderId);
    return ctx?.deviceId && result.success ? ok(result.data.map(runForPairedDevice)) : result;
  });

  ipcMain.handle(
    CHANNELS.runs.getExecutionRoot,
    handle((runId: string) => runsService.getRunExecutionRoot(runId)),
  );

  ipcMain.handle(
    CHANNELS.runs.listOutputFiles,
    handle((runId: string) => runsService.listRunOutputFiles(runId)),
  );

  ipcMain.handle(
    CHANNELS.runs.readTextFile,
    handle((payload: ReadRunTextFilePayload) => runsService.readTextFile(payload)),
  );

  ipcMain.handle(
    CHANNELS.runs.listRecent,
    (ctx: IpcInvokeContext, options: RunExperienceOptions) => handle(() =>
      runsService.listRecentRuns(options, ctx?.hiddenProviderId),
    )(ctx),
  );
  ipcMain.handle(CHANNELS.runs.listMentionableChats, (ctx: IpcInvokeContext, input: MentionableChatsQuery) =>
    handle(async () => runsService.listMentionableChats(input, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.runs.listPinned,
    (ctx: IpcInvokeContext, includeCode?: boolean) =>
      handle(async () => (await runsService.listPinnedChats(includeCode === true, ctx?.hiddenProviderId)).map(runForPairedDevice))(ctx));
  ipcMain.handle(CHANNELS.runs.listChatSections, (ctx: IpcInvokeContext, accountId: string) =>
    handle(() => {
      if (ctx?.deviceId && accountId !== ACCOUNT_ID) throw new Error("Invalid account");
      return chatSectionsService.list(accountId);
    })(ctx));
  ipcMain.handle(CHANNELS.runs.listMobileCodeChats, (ctx: IpcInvokeContext, input: MobileCodeChatsQuery) =>
    handle(() => {
      const page = chatSectionsService.listMobileChats(input, ctx?.hiddenProviderId);
      return { ...page, chats: page.chats.map(runForPairedDevice) };
    })(ctx));
  ipcMain.handle(CHANNELS.runs.listChatSectionChats,
    (ctx: IpcInvokeContext, input: Parameters<typeof chatSectionsService.listChats>[0]) =>
      handle(() => chatSectionsService.listChats(input, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.runs.createChatSection, handle(chatSectionsService.create));
  ipcMain.handle(CHANNELS.runs.renameChatSection, handle(chatSectionsService.rename));
  ipcMain.handle(CHANNELS.runs.deleteChatSection, handle(chatSectionsService.delete));
  ipcMain.handle(CHANNELS.runs.setChatSection, handle(chatSectionsService.set));

  const getById = handle((id: string, hiddenProviderId?: string) => runsService.getRunById(id, hiddenProviderId));
  ipcMain.handle(CHANNELS.runs.getById, async (ctx: IpcInvokeContext, id: string) => {
    const result = await getById(ctx, id, ctx?.hiddenProviderId);
    return ctx?.deviceId && result.success && result.data ? ok(runForPairedDevice(result.data)) : result;
  });

  ipcMain.handle(
    CHANNELS.runs.getByAccount,
    handle((accountId: string, limit?: number) => runsService.getRunsByAccount(accountId, limit)),
  );

  ipcMain.handle(
    CHANNELS.runs.getByWorkspace,
    (ctx: IpcInvokeContext, workspaceId: string, options?: WorkspaceRunListOptions) => handle(() =>
      runsService.getRunsByWorkspace(workspaceId, options, ctx?.hiddenProviderId),
    )(ctx),
  );

  ipcMain.handle(
    CHANNELS.runs.getByStatus,
    handle((accountId: string, status: RunStatus) => runsService.getRunsByStatus(accountId, status)),
  );

  ipcMain.handle(
    CHANNELS.runs.create,
    handle((payload: CreateRunPayload) => runsService.createRun(payload)),
  );

  ipcMain.handle(
    CHANNELS.runs.update,
    handle((id: string, payload: UpdateRunPayload) => runsService.updateRun(id, payload)),
  );

  ipcMain.handle(
    CHANNELS.runs.updateConversationSettings,
    (ctx: IpcInvokeContext, id: string, settings: ConversationSettings, expectedTarget?: RunTarget) =>
      handle(() => runsService.updateConversationSettings(id, settings, expectedTarget, ctx?.hiddenProviderId))(ctx),
  );

  const moveToCollection = handle((payload: MoveRunToCollectionPayload) => runsService.moveRunToCollection(payload));
  ipcMain.handle(CHANNELS.runs.moveToCollection, async (ctx: IpcInvokeContext, payload: MoveRunToCollectionPayload) => {
    const result = await moveToCollection(ctx, payload);
    return ctx?.deviceId && result.success ? ok(runForPairedDevice(result.data)) : result;
  });

  ipcMain.handle(CHANNELS.runs.rename,
    handle(async (payload: { runId: string; title: string }) =>
      runForPairedDevice(await runsService.renameMobileConversation(payload))));

  ipcMain.handle(CHANNELS.runs.setPinned, (ctx: IpcInvokeContext, payload: SetRunPinnedPayload) =>
    handle(async () => {
      const run = await runsService.setRunPinned(payload, !!ctx?.deviceId, ctx?.hiddenProviderId);
      return ctx?.deviceId ? runForPairedDevice(run) : run;
    })(ctx));

  ipcMain.handle(
    CHANNELS.runs.start,
    handle((id: string) => runsService.startRun(id)),
  );

  ipcMain.handle(
    CHANNELS.runs.complete,
    handle((id: string) => runsService.completeRun(id)),
  );

  ipcMain.handle(
    CHANNELS.runs.fail,
    handle((id: string, error: string) => runsService.failRun(id, error)),
  );

  ipcMain.handle(
    CHANNELS.runs.cancel,
    handle((id: string) => runsService.cancelRun(id)),
  );

  const deleteRun = handle((id: string) => runsService.deleteRun(id));
  ipcMain.handle(CHANNELS.runs.delete, async (ctx: IpcInvokeContext, id: string) => {
    const result = await deleteRun(ctx, id);
    if (ctx?.deviceId && result.success) emit(CHANNELS.runs.updated, { runId: id, ts: Date.now() });
    return result;
  });

  const archive = handle((id: string) => runsService.archiveRun(id));
  ipcMain.handle(CHANNELS.runs.archive, async (ctx: IpcInvokeContext, id: string) => {
    const result = await archive(ctx, id);
    if (ctx?.deviceId && result.success) emit(CHANNELS.runs.updated, { runId: id, ts: Date.now() });
    return ctx?.deviceId && result.success ? ok(runForPairedDevice(result.data)) : result;
  });

  ipcMain.handle(
    CHANNELS.runs.unarchive,
    handle((id: string) => runsService.unarchiveRun(id)),
  );

  ipcMain.handle(
    CHANNELS.runs.getDetails,
    (ctx: IpcInvokeContext, runId: string) => handle(() => runsService.getRunDetails(runId, ctx?.hiddenProviderId))(ctx),
  );

  ipcMain.handle(
    CHANNELS.runs.execute,
    (ctx: IpcInvokeContext, payload: StartRunPayload) => handle(() => runsService.executeRun(payload, ctx?.hiddenProviderId, "interactive"))(ctx),
  );

  ipcMain.handle(
    CHANNELS.runs.abort,
    handle((runId: string) => runsService.abortRun(runId)),
  );

  ipcMain.handle(
    CHANNELS.runs.continue,
    (ctx: IpcInvokeContext, payload: ContinueRunPayload) => handle(() => runsService.continueRun(payload, ctx?.hiddenProviderId, "interactive", !!ctx?.deviceId))(ctx),
  );

  ipcMain.handle(
    CHANNELS.runs.fork,
    (ctx: IpcInvokeContext, payload: ForkRunPayload) => handle(() => runsService.forkRun(payload, ctx?.hiddenProviderId))(ctx),
  );
  ipcMain.handle(CHANNELS.runs.previewHandoff, handle((runId: string) => runsService.previewHandoff(runId)));
  ipcMain.handle(CHANNELS.runs.mobileHandoffTargets,
    (ctx: IpcInvokeContext, runId: string) => handle(() => mobileHandoffTargets(runId, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.runs.handoffInPlace,
    (ctx: IpcInvokeContext, payload: HandoffInPlacePayload) => handle(async () => {
      const updated = await runsService.handoffInPlace(payload, ctx?.hiddenProviderId, !!ctx?.deviceId);
      return ctx?.deviceId ? runForPairedDevice(updated) : updated;
    })(ctx));
  ipcMain.handle(CHANNELS.runs.startHandoff, handle((payload: StartRunHandoffPayload) => runsService.startHandoff(payload)));

  ipcMain.handle(CHANNELS.runs.steer, (ctx: IpcInvokeContext, payload: RunSteerPayload) =>
    handle(() => runsService.steerRun(payload, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.runs.compactContext, (ctx: IpcInvokeContext, payload: RunCompactContextPayload) =>
    handle(() => runsService.compactContext(payload, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.runs.inputStatus, handle((payload: RunInputStatusPayload) => runsService.getInputStatus(payload)));
  ipcMain.handle(CHANNELS.runs.getFollowUpSuggestion, handle((runId: string, turnId: number) => runsService.getFollowUpSuggestion(runId, turnId)));
  ipcMain.handle(CHANNELS.runs.decidePlan, handle((payload: PlanDecisionPayload) => runsService.decidePlan(payload)));
  ipcMain.handle(CHANNELS.runs.answerAsyncQuestions, handle((payload: AnswerAsyncQuestionsPayload) => runsService.answerAsyncQuestions(payload)));
  ipcMain.handle(CHANNELS.runs.dismissAsyncQuestions, handle((payload: DismissAsyncQuestionsPayload) => runsService.dismissAsyncQuestions(payload)));

  ipcMain.handle(
    CHANNELS.runs.executeReview,
    handle((payload: ReviewRunPayload) => runsService.executeReview(payload)),
  );

  ipcMain.handle(
    CHANNELS.runs.canResume,
    handle((runId: string) => runsService.canResumeRun(runId)),
  );

  ipcMain.handle(
    CHANNELS.runs.deleteSession,
    handle((runId: string) => runsService.deleteRunSession(runId)),
  );

  // Run Context
  ipcMain.handle(
    CHANNELS.runContext.getByRun,
    handle((runId: string) => runsService.getContextByRun(runId)),
  );

  ipcMain.handle(
    CHANNELS.runContext.add,
    handle((payload: CreateRunContextPayload) => runsService.addContext(payload)),
  );

  ipcMain.handle(
    CHANNELS.runContext.remove,
    handle((id: number) => runsService.removeContext(id)),
  );

  // Run Artifacts
  ipcMain.handle(
    CHANNELS.runArtifacts.getByRun,
    handle((runId: string, sinceId?: number) => runsService.getArtifactsByRun(runId, sinceId)),
  );

  ipcMain.handle(
    CHANNELS.runArtifacts.readImage,
    handle((payload: ReadArtifactImagePayload) => runsService.readArtifactImage(payload)),
  );
  ipcMain.handle(CHANNELS.runArtifacts.readAttachmentImage,
    handle((payload: ReadAttachmentImagePayload) => runsService.readAttachmentImage(payload)));
  ipcMain.handle(CHANNELS.runArtifacts.resolveFilePath,
    handle((payload: ResolveArtifactPathPayload) => runsService.resolveReplicaFile(payload)));
  ipcMain.handle(CHANNELS.runArtifacts.resolveAttachmentPath,
    handle((payload: ResolveAttachmentPathPayload) => runsService.resolveAttachmentPath(payload)));
  ipcMain.handle(CHANNELS.runArtifacts.readAttachmentFile,
    handle((payload: ResolveAttachmentPathPayload) => runsService.readAttachmentFile(payload)));
  ipcMain.handle(CHANNELS.runArtifacts.describeAttachmentFile,
    handle((payload: ResolveAttachmentPathPayload) => runsService.describeAttachmentFile(payload)));
  ipcMain.handle(CHANNELS.runArtifacts.readAttachmentChunk,
    handle((payload: ReadRunAttachmentPayload) => runsService.readAttachmentChunk(payload)));

  ipcMain.handle(
    CHANNELS.runArtifacts.add,
    handle((payload: CreateRunArtifactPayload) => runsService.addArtifact(payload)),
  );

  ipcMain.handle(
    CHANNELS.runArtifacts.remove,
    handle((id: number) => runsService.removeArtifact(id)),
  );


  // Tool Calls
  ipcMain.handle(CHANNELS.runToolCalls.getOutput,
    handle((runId: string, toolId: number) => runsService.getToolOutput(runId, toolId)));
  ipcMain.handle(
    CHANNELS.runToolCalls.getByRun,
    handle((runId: string, sinceUpdatedAt?: Date) => runsService.getToolCallsByRun(runId, sinceUpdatedAt)),
  );

  // Run Turns
  ipcMain.handle(
    CHANNELS.runTurns.getByRun,
    handle((runId: string) => runsService.getTurnsByRun(runId)),
  );
  ipcMain.handle(
    CHANNELS.runTurns.getChangesDiff,
    handle((runId: string, turnId: number) =>
      runsService.getTurnChangesDiff(runId, turnId),
    ),
  );
  ipcMain.handle(
    CHANNELS.runTurns.undoChanges,
    handle((runId: string, turnId: number) =>
      runsService.undoTurnChanges(runId, turnId),
    ),
  );

  // Tool Approval (interactive)
  ipcMain.handle(
    CHANNELS.runs.toolApprovalResponse,
    handle((response: ToolApprovalResponse) => {
      handleToolApprovalResponse(response);
    }),
  );

  // Requests still waiting on the user — for a client (phone) that connected
  // after the push went out, or is reopening on a notification.
  ipcMain.handle(
    CHANNELS.runs.listPendingApprovals,
    (ctx: IpcInvokeContext, runId?: string) => handle(() => runsService.pendingApprovals(runId, ctx?.hiddenProviderId))(ctx),
  );
}

export function unregisterRunsIpc(): void {
  runQueueProjections.clear();
  ipcMain.removeHandler(CHANNELS.runs.publishQueue);
  ipcMain.removeHandler(CHANNELS.runs.getQueue);
  ipcMain.removeHandler(CHANNELS.runs.steer);
  ipcMain.removeHandler(CHANNELS.runs.compactContext);
  ipcMain.removeHandler(CHANNELS.runs.inputStatus);
  ipcMain.removeHandler(CHANNELS.runs.getFollowUpSuggestion);
  ipcMain.removeHandler(CHANNELS.runs.decidePlan);
  ipcMain.removeHandler(CHANNELS.runs.answerAsyncQuestions);
  ipcMain.removeHandler(CHANNELS.runs.dismissAsyncQuestions);
  [
    CHANNELS.runs.getAll,
    CHANNELS.runs.listArchived,
    CHANNELS.runs.listActive,
    CHANNELS.runs.getExecutionRoot,
    CHANNELS.runs.listOutputFiles,
    CHANNELS.runs.listOutputs,
    CHANNELS.runs.readOutputFile,
    CHANNELS.runs.readTextFile,
    CHANNELS.runs.listRecent,
    CHANNELS.runs.listMentionableChats,
    CHANNELS.runs.listPinned,
    CHANNELS.runs.listChatSections,
    CHANNELS.runs.listMobileCodeChats,
    CHANNELS.runs.listChatSectionChats,
    CHANNELS.runs.createChatSection,
    CHANNELS.runs.renameChatSection,
    CHANNELS.runs.deleteChatSection,
    CHANNELS.runs.setChatSection,
    CHANNELS.runs.getById,
    CHANNELS.runs.getByAccount,
    CHANNELS.runs.getByWorkspace,
    CHANNELS.runs.getByStatus,
    CHANNELS.runs.create,
    CHANNELS.runs.update,
    CHANNELS.runs.rename,
    CHANNELS.runs.updateConversationSettings,
    CHANNELS.runs.moveToCollection,
    CHANNELS.runs.setPinned,
    CHANNELS.runs.start,
    CHANNELS.runs.complete,
    CHANNELS.runs.fail,
    CHANNELS.runs.cancel,
    CHANNELS.runs.delete,
    CHANNELS.runs.archive,
    CHANNELS.runs.unarchive,
    CHANNELS.runs.getDetails,
    CHANNELS.runs.getHistory,
    CHANNELS.runs.readHistoryContent,
    CHANNELS.runs.getShare,
    CHANNELS.runs.createShare,
    CHANNELS.runs.revokeShare,
    CHANNELS.runs.execute,
    CHANNELS.runs.abort,
    CHANNELS.runs.continue,
    CHANNELS.runs.startRealtime,
    CHANNELS.runs.createRealtimeConversation,
    CHANNELS.runs.stopRealtime,
    CHANNELS.runs.fork,
    CHANNELS.runs.mobileHandoffTargets,
    CHANNELS.runs.previewHandoff,
    CHANNELS.runs.startHandoff,
    CHANNELS.runs.handoffInPlace,
    CHANNELS.runs.executeReview,
    CHANNELS.runs.canResume,
    CHANNELS.runs.deleteSession,
    CHANNELS.runContext.getByRun,
    CHANNELS.runContext.add,
    CHANNELS.runContext.remove,
    CHANNELS.runArtifacts.getByRun,
    CHANNELS.runArtifacts.readImage,
    CHANNELS.runArtifacts.readAttachmentImage,
    CHANNELS.runArtifacts.resolveAttachmentPath,
    CHANNELS.runArtifacts.resolveFilePath,
    CHANNELS.runArtifacts.readAttachmentFile,
    CHANNELS.runArtifacts.describeAttachmentFile,
    CHANNELS.runArtifacts.readAttachmentChunk,
    CHANNELS.runArtifacts.add,
    CHANNELS.runArtifacts.remove,
    CHANNELS.runToolCalls.getByRun,
    CHANNELS.runToolCalls.getOutput,
    CHANNELS.runTurns.getByRun,
    CHANNELS.runTurns.getChangesDiff,
    CHANNELS.runTurns.undoChanges,
    CHANNELS.runs.toolApprovalResponse,
    CHANNELS.runs.listPendingApprovals,
  ].forEach((channel) => ipcMain.removeHandler(channel));
}
