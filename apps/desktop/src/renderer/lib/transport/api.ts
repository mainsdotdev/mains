import { CHANNELS } from "../../../shared/ipc-kit/channels";
import { getTransport } from "./registry";

/**
 * Imperative backend method calls routed through the active transport — the
 * request/response counterpart of {@link appEvents}. Drop-in for the matching
 * `window.api.<ns>.<method>` calls that are NOT already wrapped in RTK Query;
 * call sites change only `window.api` → `appApi`.
 *
 * RTK Query data calls already route through the transport (via `ipcBaseQuery`).
 * This covers the remaining direct, imperative calls so they too reach a remote
 * backend. Method signatures are derived from `window.api` via `typeof` (zero
 * duplication; compile-time only).
 *
 * Only backend operations live here. Local-shell calls stay on `window.api.*`
 * because they act on the user's local machine even when the backend is remote:
 * `shell.*` (open URLs/files locally), `platform.*`, `updates.*`, `app.*`, and
 * `workspace.selectDirectory` (native dialog).
 *
 * Caveat: the WebSocket transport serializes args as JSON, so `Date`/`Buffer`
 * args don't survive a remote hop the way Electron's structured clone preserves
 * them (e.g. `runs.getToolCalls`'s optional `Date`). Tracked for a follow-up
 * (JSON reviver / superjson). See docs/design/remote-backend.md.
 */

type AsyncFn = (...args: any[]) => Promise<unknown>;

function method<F extends AsyncFn>(channel: string): F {
  return ((...args: unknown[]) => getTransport().invoke(channel, args)) as F;
}

export const appApi = {
  search: {
    chatMessages: method<typeof window.api.search.chatMessages>(CHANNELS.search.chatMessages),
  },
  playbooks: {
    uploadFile: method<typeof window.api.playbooks.uploadFile>(CHANNELS.playbooks.uploadFile),
    readFile: method<typeof window.api.playbooks.readFile>(CHANNELS.playbooks.readFile),
    releaseUndoFiles: method<typeof window.api.playbooks.releaseUndoFiles>(CHANNELS.playbooks.releaseUndoFiles),
    webhookSettings: method<typeof window.api.playbooks.webhookSettings>(CHANNELS.playbooks.webhookSettings),
    configureWebhook: method<typeof window.api.playbooks.configureWebhook>(CHANNELS.playbooks.configureWebhook),
    githubWebhook: method<typeof window.api.playbooks.githubWebhook>(CHANNELS.playbooks.githubWebhook),
    sendWebhookTest: method<typeof window.api.playbooks.sendWebhookTest>(CHANNELS.playbooks.sendWebhookTest),
  },
  pulse: {
    webhookSettings: method<typeof window.api.pulse.webhookSettings>(CHANNELS.pulse.webhookSettings),
    configureWebhook: method<typeof window.api.pulse.configureWebhook>(CHANNELS.pulse.configureWebhook),
    githubWebhook: method<typeof window.api.pulse.githubWebhook>(CHANNELS.pulse.githubWebhook),
    sendWebhookTest: method<typeof window.api.pulse.sendWebhookTest>(CHANNELS.pulse.sendWebhookTest),
  },
  bridge: {
    storageOverview: method<typeof window.api.bridge.storageOverview>(CHANNELS.bridge.storageOverview),
    deleteStorageRun: method<typeof window.api.bridge.deleteStorageRun>(CHANNELS.bridge.deleteStorageRun),
    signIn: method<typeof window.api.bridge.signIn>(CHANNELS.bridge.signIn),
    signOut: method<typeof window.api.bridge.signOut>(CHANNELS.bridge.signOut),
    setProjectLocalOnly: method<typeof window.api.bridge.setProjectLocalOnly>(CHANNELS.bridge.setProjectLocalOnly),
    includeLocalHistory: method<typeof window.api.bridge.includeLocalHistory>(CHANNELS.bridge.includeLocalHistory),
    refreshAuth: method<typeof window.api.bridge.refreshAuth>(CHANNELS.bridge.refreshAuth),
    approveBackend: method<typeof window.api.bridge.approveBackend>(CHANNELS.bridge.approveBackend),
    confirmAccountKey: method<typeof window.api.bridge.confirmAccountKey>(CHANNELS.bridge.confirmAccountKey),
    rejectBackend: method<typeof window.api.bridge.rejectBackend>(CHANNELS.bridge.rejectBackend),
    requestApproval: method<typeof window.api.bridge.requestApproval>(CHANNELS.bridge.requestApproval),
    revokeBackend: method<typeof window.api.bridge.revokeBackend>(CHANNELS.bridge.revokeBackend),
    enterRecoveryCode: method<typeof window.api.bridge.enterRecoveryCode>(CHANNELS.bridge.enterRecoveryCode),
    takeRecoveryCode: method<typeof window.api.bridge.takeRecoveryCode>(CHANNELS.bridge.takeRecoveryCode),
    regenerateRecoveryCode: method<typeof window.api.bridge.regenerateRecoveryCode>(CHANNELS.bridge.regenerateRecoveryCode),
  },
  account: {
    get: method<typeof window.api.account.get>(CHANNELS.account.get),
  },
  atlas: {
    get: method<typeof window.api.atlas.get>(CHANNELS.atlas.get),
    getRevision: method<typeof window.api.atlas.getRevision>(CHANNELS.atlas.getRevision),
    resolveConflict: method<typeof window.api.atlas.resolveConflict>(CHANNELS.atlas.resolveConflict),
    resolveFile: method<typeof window.api.atlas.resolveFile>(CHANNELS.atlas.resolveFile),
  },
  runs: {
    getHistory: method<typeof window.api.runs.getHistory>(CHANNELS.runs.getHistory),
    getShare: method<typeof window.api.runs.getShare>(CHANNELS.runs.getShare),
    createShare: method<typeof window.api.runs.createShare>(CHANNELS.runs.createShare),
    revokeShare: method<typeof window.api.runs.revokeShare>(CHANNELS.runs.revokeShare),
    previewHandoff: method<typeof window.api.runs.previewHandoff>(CHANNELS.runs.previewHandoff),
    handoffInPlace: method<typeof window.api.runs.handoffInPlace>(CHANNELS.runs.handoffInPlace),
    startHandoff: method<typeof window.api.runs.startHandoff>(CHANNELS.runs.startHandoff),
    getById: method<typeof window.api.runs.getById>(CHANNELS.runs.getById),
    getByWorkspace: method<typeof window.api.runs.getByWorkspace>(
      CHANNELS.runs.getByWorkspace,
    ),
    getToolCalls: method<typeof window.api.runs.getToolCalls>(
      CHANNELS.runToolCalls.getByRun,
    ),
    getToolOutput: method<typeof window.api.runs.getToolOutput>(CHANNELS.runToolCalls.getOutput),
    getExecutionRoot: method<typeof window.api.runs.getExecutionRoot>(
      CHANNELS.runs.getExecutionRoot,
    ),
    readTextFile: method<typeof window.api.runs.readTextFile>(CHANNELS.runs.readTextFile),
    execute: method<typeof window.api.runs.execute>(CHANNELS.runs.execute),
    continue: method<typeof window.api.runs.continue>(CHANNELS.runs.continue),
    steer: method<typeof window.api.runs.steer>(CHANNELS.runs.steer),
    compactContext: method<typeof window.api.runs.compactContext>(CHANNELS.runs.compactContext),
    inputStatus: method<typeof window.api.runs.inputStatus>(CHANNELS.runs.inputStatus),
    answerAsyncQuestions: method<typeof window.api.runs.answerAsyncQuestions>(CHANNELS.runs.answerAsyncQuestions),
    dismissAsyncQuestions: method<typeof window.api.runs.dismissAsyncQuestions>(CHANNELS.runs.dismissAsyncQuestions),
    createRealtimeConversation: method<typeof window.api.runs.createRealtimeConversation>(CHANNELS.runs.createRealtimeConversation),
    startRealtime: method<typeof window.api.runs.startRealtime>(CHANNELS.runs.startRealtime),
    stopRealtime: method<typeof window.api.runs.stopRealtime>(CHANNELS.runs.stopRealtime),
    canResume: method<typeof window.api.runs.canResume>(CHANNELS.runs.canResume),
    fork: method<typeof window.api.runs.fork>(CHANNELS.runs.fork),
    executeReview: method<typeof window.api.runs.executeReview>(
      CHANNELS.runs.executeReview,
    ),
    archive: method<typeof window.api.runs.archive>(CHANNELS.runs.archive),
    listPendingApprovals: method<typeof window.api.runs.listPendingApprovals>(
      CHANNELS.runs.listPendingApprovals,
    ),
    respondToolApproval: method<typeof window.api.runs.respondToolApproval>(
      CHANNELS.runs.toolApprovalResponse,
    ),
  },
  runArtifacts: {
    resolveFilePath: method<typeof window.api.runArtifacts.resolveFilePath>(CHANNELS.runArtifacts.resolveFilePath),
    readAttachmentImage: method<typeof window.api.runArtifacts.readAttachmentImage>(CHANNELS.runArtifacts.readAttachmentImage),
    resolveAttachmentPath: method<typeof window.api.runArtifacts.resolveAttachmentPath>(CHANNELS.runArtifacts.resolveAttachmentPath),
    readAttachmentFile: method<typeof window.api.runArtifacts.readAttachmentFile>(CHANNELS.runArtifacts.readAttachmentFile),
    getByRun: method<typeof window.api.runArtifacts.getByRun>(
      CHANNELS.runArtifacts.getByRun,
    ),
  },
  runTurns: {
    getByRun: method<typeof window.api.runTurns.getByRun>(
      CHANNELS.runTurns.getByRun,
    ),
  },
  terminal: {
    destroyIdle: method<typeof window.api.terminal.destroyIdle>(CHANNELS.terminal.destroyIdle),
    attach: method<typeof window.api.terminal.attach>(CHANNELS.terminal.attach),
    list: method<typeof window.api.terminal.list>(CHANNELS.terminal.list),
    create: method<typeof window.api.terminal.create>(CHANNELS.terminal.create),
    write: method<typeof window.api.terminal.write>(CHANNELS.terminal.write),
    resize: method<typeof window.api.terminal.resize>(CHANNELS.terminal.resize),
    destroy: method<typeof window.api.terminal.destroy>(
      CHANNELS.terminal.destroy,
    ),
  },
  fileExplorer: {
    readFile: method<typeof window.api.fileExplorer.readFile>(
      CHANNELS.fileExplorer.readFile,
    ),
    readFileText: method<typeof window.api.fileExplorer.readFileText>(
      CHANNELS.fileExplorer.readFileText,
    ),
    saveFileAs: method<typeof window.api.fileExplorer.saveFileAs>(
      CHANNELS.fileExplorer.saveFileAs,
    ),
    writeFileText: method<typeof window.api.fileExplorer.writeFileText>(
      CHANNELS.fileExplorer.writeFileText,
    ),
    listDir: method<typeof window.api.fileExplorer.listDir>(
      CHANNELS.fileExplorer.listDir,
    ),
    searchFiles: method<typeof window.api.fileExplorer.searchFiles>(
      CHANNELS.fileExplorer.searchFiles,
    ),
    searchText: method<typeof window.api.fileExplorer.searchText>(
      CHANNELS.fileExplorer.searchText,
    ),
    getPathInfo: method<typeof window.api.fileExplorer.getPathInfo>(
      CHANNELS.fileExplorer.getPathInfo,
    ),
  },
  workspace: {
    getLatestDiff: method<typeof window.api.workspace.getLatestDiff>(
      CHANNELS.workspace.getLatestDiff,
    ),
    getLatestDiffSummary: method<
      typeof window.api.workspace.getLatestDiffSummary
    >(CHANNELS.workspace.getLatestDiffSummary),
    deleteLatestDiff: method<typeof window.api.workspace.deleteLatestDiff>(
      CHANNELS.workspace.deleteLatestDiff,
    ),
  },
};
