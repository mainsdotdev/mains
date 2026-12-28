import type { Playbook, PlaybookFile, PlaybookUpload, PlaybookListOptions, PlaybookSummary, PlaybookRun, PlaybookRunSummary, PlaybookDraft, PlaybookIdentity,
  PlaybookDecision, PlaybookWebhook, SavePlaybook, StartPlaybook } from "@mains/contracts/playbooks";
import type { PlanDecisionPayload, PlanDecisionResult } from "@mains/contracts/plan-decision";
import type { SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";
import type { RateLimitReadMode } from "@mains/contracts/provider-usage";
import type { WriteFileTextOptions } from "@mains/contracts/file-text";
import type { BridgeSignInInput, BridgeApprovalRequest } from "@mains/contracts/bridge-auth";
import type { AtlasAutoTagging, AtlasSaveBookmark, AtlasCreatePage, AtlasGeneratedOptions, AtlasIdentity, AtlasLibraryOptions, AtlasListOptions, AtlasSaveFile, AtlasSavePage, AtlasSetCoverPreset, AtlasUpdateItem, AtlasUploadFile, AtlasRestorePage, AtlasResolveConflict } from "@mains/contracts/atlas";
import type { AtlasMobileSetTrash } from "@mains/contracts/atlas-mobile";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import type { GoalMutationOrigin, GoalSetParams } from "@mains/contracts/provider-goals";
import type { ProviderConnectorsUpdatedEvent } from "@mains/contracts/provider-connectors";
import type { DashboardQuery, ProviderFilter } from "@mains/contracts/stats";
import type { LocalImagePreviewSize } from "@mains/contracts/image-preview";
import type { WindowAppearance } from "@mains/contracts/window-appearance";
import type { NewMenuRequest } from "../shared/new-menu";
import type { NativeCommandMenuEvent, NativeCommandMenuRequest } from "../shared/native-command-menu";
import type { NavigationRailGlassFrame } from "../shared/navigation-rail-glass";
import type { NativeDropdownRequest } from "../shared/native-dropdown";
import { isDictationSupported, type DictationEvent, type DictationStart } from "../shared/dictation";
import { contextBridge, ipcRenderer } from "electron";
import type { RunCompactContextPayload, RunExperienceOptions, RunSteerPayload, RunInputStatusPayload, WorkspaceRunListOptions } from "@mains/contracts/runs";
import type { AnswerAsyncQuestionsPayload, AnswerAsyncQuestionsResponse, DismissAsyncQuestionsPayload } from "@mains/contracts/async-questions";
import type { CreateRealtimeConversationPayload, CreateRealtimeConversationResponse, RunRealtimeStartPayload, RunRealtimeStopPayload, RunRealtimeEvent } from "@mains/contracts/realtime";
import type { RunPullRequestCreatedEvent } from "@mains/contracts/runs";
import os from "node:os";
import { CHANNELS } from "../shared/ipc-kit/channels";
import type { ModeId } from "../shared/modes";
import type {
  AppshotCapture,
  AppshotsConfiguration,
  AppshotsSystemSettingsPane,
} from "../shared/appshots";
import type {
  KeyboardShortcutId,
} from "../shared/keyboard-shortcuts";
import type { AppIconId } from "../shared/app-icons";
import type { TextSearchQuery } from "@mains/contracts/text-search";
import type { ChatMessageSearchPage, ChatMessageSearchQuery } from "@mains/contracts/search";
import type { GitHubWebhookRequest, GitHubWebhookSettings } from "@mains/contracts/pulse-webhooks";
import type { ServiceResponse } from "@mains/contracts/service-response";
import type { CancelWorkspaceClonePayload, RetryWorkspaceSetupPayload } from "@mains/contracts/workspace-intake";
import type { WorktreeProgress, WorktreeProgressRequest, CancelWorktreePayload } from "@mains/contracts/workspace-intake";
import type { TerminalCreateOptions, TerminalDataEvent, TerminalExitEvent, TerminalSession, TerminalSnapshot, TerminalWriteOptions } from "@mains/contracts/terminal";
import type { CreatePrPayload, CreatePrResult, PrAttachmentChunk } from "@mains/contracts/pr-attachments";
import type { ReviewBranchDiff, ReviewCommitList, ReviewDiff } from "@mains/contracts/review-diff";
import type { BrowserAnnotationTheme } from "../shared/browser-annotation";
import type { BrowserOverlayFrame } from "../shared/browser-overlay-frame";
import type { HtmlAppAppearance, HtmlAppIconTarget, InstalledHtmlApp } from "../shared/html-apps";
import type { HtmlAppEditorId, HtmlAppSetupReview, PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import type {
  BrowserChatAction,
  BrowserChatContext,
  BrowserChatWindowState,
} from "../shared/browser-chat-window";

type BrowserDownloadState =
  | "progressing"
  | "paused"
  | "completed"
  | "cancelled"
  | "interrupted";

interface BrowserDownload {
  id: string;
  tabId: string | null;
  fileName: string;
  savePath: string;
  sourceUrl: string;
  mimeType: string;
  state: BrowserDownloadState;
  receivedBytes: number;
  totalBytes: number;
  speedBytesPerSecond: number;
  startedAt: string;
  updatedAt: string;
}

interface BrowserHistoryEntry {
  id: string;
  url: string;
  title: string;
  faviconUrl: string | null;
  visitedAt: string;
  visitCount: number;
}

type BrowserDevicePresetId =
  | "responsive"
  | "iphone-se"
  | "iphone-14-pro"
  | "iphone-14-pro-max"
  | "pixel-7"
  | "galaxy-s20-ultra"
  | "surface-duo"
  | "ipad-mini"
  | "ipad-air"
  | "nest-hub";

interface BrowserDeviceEmulation {
  enabled: boolean;
  presetId: BrowserDevicePresetId;
  width: number;
  height: number;
  deviceScaleFactor: number;
  scale: number;
}

type BrowserClearDataTimeRange =
  | "last-hour"
  | "last-day"
  | "last-week"
  | "last-four-weeks"
  | "all-time";

interface BrowserClearDataOptions {
  timeRange: BrowserClearDataTimeRange;
  history: boolean;
  cookiesAndSiteData: boolean;
  cache: boolean;
  downloads: boolean;
}

// Expose IPC methods to renderer process
const api = {
  assistants: {
    assignment: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.assignment, accountId, id),
    prepareWelcome: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.prepareWelcome, accountId, id),
    setupProfile: (accountId: string, id: string, input: import("@mains/contracts/assistants").AssistantProfileSetupAction) => ipcRenderer.invoke(CHANNELS.assistants.setupProfile, accountId, id, input),
    respondWelcome: (accountId: string, id: string, answer: string | null, execution?: import("@mains/contracts/assistants").AssistantExecution) => ipcRenderer.invoke(CHANNELS.assistants.respondWelcome, accountId, id, answer, execution),
    overview: (accountId: string): Promise<ServiceResponse<import("@mains/contracts/assistants").AssistantOverview>> => ipcRenderer.invoke(CHANNELS.assistants.overview, accountId),
    skillCatalog: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.skillCatalog, accountId, id),
    generateSkill: (accountId: string, id: string, request: string) => ipcRenderer.invoke(CHANNELS.assistants.generateSkill, accountId, id, request),
    saveSkill: (accountId: string, id: string, skill: { draft: import("@mains/contracts/assistants").AssistantSkillDraft } | { document: string }) => ipcRenderer.invoke(CHANNELS.assistants.saveSkill, accountId, id, skill),
    teamWork: (accountId: string, teamId: string): Promise<ServiceResponse<import("@mains/contracts/assistants").AssistantTeamWork>> => ipcRenderer.invoke(CHANNELS.assistants.teamWork, accountId, teamId),
    create: (payload: import("@mains/contracts/assistants").CreateAssistant) => ipcRenderer.invoke(CHANNELS.assistants.create, payload),
    createTeam: (payload: { accountId: string; name: string }) => ipcRenderer.invoke(CHANNELS.assistants.createTeam, payload),
    changeTeam: (payload: import("@mains/contracts/assistants").ChangeAssistantTeam) => ipcRenderer.invoke(CHANNELS.assistants.changeTeam, payload),
    updateProfile: (payload: import("@mains/contracts/assistants").UpdateAssistantProfile) => ipcRenderer.invoke(CHANNELS.assistants.updateProfile, payload),
    setPinned: (payload: import("@mains/contracts/assistants").SetAssistantPinned) => ipcRenderer.invoke(CHANNELS.assistants.setPinned, payload),
    archive: (accountId: string, id: string, archived: boolean) => ipcRenderer.invoke(CHANNELS.assistants.archive, accountId, id, archived),
    remove: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.remove, accountId, id),
    conversations: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.conversations, accountId, id),
    send: (payload: import("@mains/contracts/assistants").SendAssistantMessage) => ipcRenderer.invoke(CHANNELS.assistants.send, payload),
    saveMemory: (payload: import("@mains/contracts/assistants").SaveAssistantMemory) => ipcRenderer.invoke(CHANNELS.assistants.saveMemory, payload),
    removeMemory: (accountId: string, id: string, revision: number) => ipcRenderer.invoke(CHANNELS.assistants.removeMemory, accountId, id, revision),
    assign: (payload: import("@mains/contracts/assistants").AssignAssistantTask) => ipcRenderer.invoke(CHANNELS.assistants.assign, payload),
    reviewPullRequest: (payload: import("@mains/contracts/assistants").ReviewPullRequestWithAssistant) => ipcRenderer.invoke(CHANNELS.assistants.reviewPullRequest, payload),
    pullRequestReviews: (accountId: string, ref: import("@mains/contracts/pull-requests").PrRefInput, selectedId?: string) => ipcRenderer.invoke(CHANNELS.assistants.pullRequestReviews, accountId, ref, selectedId),
    cancel: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.cancel, accountId, id),
    reconcile: (accountId: string, id: string) => ipcRenderer.invoke(CHANNELS.assistants.reconcile, accountId, id),
    followup: (accountId: string, id: string, messageId: string, message: string) => ipcRenderer.invoke(CHANNELS.assistants.followup, accountId, id, messageId, message),
  },
  // Entity operations (canonical content)
  entities: {
    getAll: (options?: {
      kind?: string;
      connectionId?: string;
      limit?: number;
    }) => ipcRenderer.invoke(CHANNELS.entities.getAll, options),
    getById: (id: string) => ipcRenderer.invoke(CHANNELS.entities.getById, id),
    create: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.entities.create, payload),
    update: (id: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.entities.update, id, payload),
    delete: (id: string) => ipcRenderer.invoke(CHANNELS.entities.delete, id),
    search: (query: string, options?: { kind?: string; limit?: number }) =>
      ipcRenderer.invoke(CHANNELS.entities.search, query, options),
  },
  search: {
    chatMessages: (input: ChatMessageSearchQuery): Promise<ServiceResponse<ChatMessageSearchPage>> =>
      ipcRenderer.invoke(CHANNELS.search.chatMessages, input),
    query: (input: {
      query: string;
      accountId?: string;
      limitPerKind?: number;
    }) => ipcRenderer.invoke(CHANNELS.search.query, input),
  },
  // Issue operations (actionable domain)
  issues: {
    getAll: (options?: { provider?: string; category?: "open" | "closed"; repo?: string; limit?: number }) =>
      ipcRenderer.invoke(CHANNELS.issues.getAll, options),
    listStatuses: () => ipcRenderer.invoke(CHANNELS.issues.listStatuses),
    getById: (entityId: string) =>
      ipcRenderer.invoke(CHANNELS.issues.getById, entityId),
    getDetail: (entityId: string) =>
      ipcRenderer.invoke(CHANNELS.issues.getDetail, entityId),
    create: (payload: unknown) => ipcRenderer.invoke(CHANNELS.issues.create, payload),
    update: (entityId: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.issues.update, entityId, payload),
    delete: (entityId: string) => ipcRenderer.invoke(CHANNELS.issues.delete, entityId),
  },
  // Account operations
  account: {
    get: () => ipcRenderer.invoke(CHANNELS.account.get),
    update: (payload: unknown) => ipcRenderer.invoke(CHANNELS.account.update, payload),
  },
  // Sync operations
  sync: {
    runEntitySync: (provider?: string) => ipcRenderer.invoke(CHANNELS.sync.runEntitySync, provider),
    listIssueStates: (resourceId: string) =>
      ipcRenderer.invoke(CHANNELS.sync.listIssueStates, resourceId),
    setIssueStatusMapping: (input: { resourceId: string; stateId: string; statusId: string | null }) =>
      ipcRenderer.invoke(CHANNELS.sync.setIssueStatusMapping, input),
  },
  // Connections aggregate (identity + tokens + states). See ADR-0002.
  connections: {
    // ── integration-state list (Settings page) ──
    listStates: () => ipcRenderer.invoke(CHANNELS.connections.listStates),
    updateState: (
      id: string,
      payload: { isConnected: boolean; connectionId?: string | null },
    ) => ipcRenderer.invoke(CHANNELS.connections.updateState, id, payload),
    // ── credentials ──
    saveCredentials: (payload: {
      provider: string;
      connectionId: string;
      [key: string]: any;
    }) => ipcRenderer.invoke(CHANNELS.connections.saveCredentials, payload),
    checkCredentials: (provider: string) =>
      ipcRenderer.invoke(CHANNELS.connections.checkCredentials, provider),
    // ── identity + resource discovery ──
    getByProvider: (provider: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getByProvider, provider),
    revoke: (provider: string) =>
      ipcRenderer.invoke(CHANNELS.connections.revoke, provider),
    getGithubRepos: (connectionId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getGithubRepos, connectionId),
    githubDeviceStart: () =>
      ipcRenderer.invoke(CHANNELS.connections.githubDeviceStart),
    githubDevicePoll: (deviceCode: string) =>
      ipcRenderer.invoke(CHANNELS.connections.githubDevicePoll, deviceCode),
    getLinearTeams: (connectionId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getLinearTeams, connectionId),
    getJiraProjects: (connectionId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getJiraProjects, connectionId),
    getAsanaProjects: (connectionId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getAsanaProjects, connectionId),
    getGitlabProjects: (connectionId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getGitlabProjects, connectionId),
    getTrelloBoards: (connectionId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getTrelloBoards, connectionId),
    saveResources: (payload: {
      provider: string;
      connectionId: string;
      resources?: any[];
      sources?: string[];
    }) => ipcRenderer.invoke(CHANNELS.connections.saveResources, payload),
    deleteResource: (resourceId: string) =>
      ipcRenderer.invoke(CHANNELS.connections.deleteResource, resourceId),
    getSelectedResources: (provider: string) =>
      ipcRenderer.invoke(CHANNELS.connections.getSelectedResources, provider),
  },
  // SSH tunneling for remote backends (runs the local ssh client; not served remotely)
  ssh: {
    cancelTunnelOpen: (requestId: string) => ipcRenderer.invoke(CHANNELS.ssh.cancelTunnelOpen, requestId),
    discoverHosts: () => ipcRenderer.invoke(CHANNELS.ssh.discoverHosts),
    openTunnel: (input: {
      requestId?: string;
      host: string;
      remotePort: number;
      remoteCommand?: string | null;
    }) => ipcRenderer.invoke(CHANNELS.ssh.openTunnel, input),
    closeTunnel: (id: string) =>
      ipcRenderer.invoke(CHANNELS.ssh.closeTunnel, id),
  },
  // Encrypted at-rest storage for direct-mode backend owner tokens (local-only)
  bridge: {
    getAuthStatus: () => ipcRenderer.invoke(CHANNELS.bridge.getAuthStatus),
    signIn: (input: BridgeSignInInput) => ipcRenderer.invoke(CHANNELS.bridge.signIn, input),
    signOut: (removeAccountObjects = false) => ipcRenderer.invoke(CHANNELS.bridge.signOut, removeAccountObjects),
    refreshAuth: () => ipcRenderer.invoke(CHANNELS.bridge.refreshAuth),
    approveBackend: (input: Pick<BridgeApprovalRequest, "requestId" | "backendId" | "publicKey" | "signingPublicKey" | "code">) => ipcRenderer.invoke(CHANNELS.bridge.approveBackend, input),
    confirmAccountKey: (fingerprint: string) => ipcRenderer.invoke(CHANNELS.bridge.confirmAccountKey, fingerprint),
    rejectBackend: (requestId: string) => ipcRenderer.invoke(CHANNELS.bridge.rejectBackend, requestId),
    requestApproval: () => ipcRenderer.invoke(CHANNELS.bridge.requestApproval),
    revokeBackend: (backendId: string) => ipcRenderer.invoke(CHANNELS.bridge.revokeBackend, backendId),
    enterRecoveryCode: (code: string) => ipcRenderer.invoke(CHANNELS.bridge.enterRecoveryCode, code),
    takeRecoveryCode: () => ipcRenderer.invoke(CHANNELS.bridge.takeRecoveryCode),
    regenerateRecoveryCode: () => ipcRenderer.invoke(CHANNELS.bridge.regenerateRecoveryCode),
    getStatus: () => ipcRenderer.invoke(CHANNELS.bridge.getStatus),
    storageOverview: () => ipcRenderer.invoke(CHANNELS.bridge.storageOverview),
    deleteStorageRun: (runId: string) => ipcRenderer.invoke(CHANNELS.bridge.deleteStorageRun, runId),
    syncNow: () => ipcRenderer.invoke(CHANNELS.bridge.syncNow),
    getProjectScopes: () => ipcRenderer.invoke(CHANNELS.bridge.getProjectScopes),
    setProjectLocalOnly: (projectId: string, localOnly: boolean) => ipcRenderer.invoke(CHANNELS.bridge.setProjectLocalOnly, projectId, localOnly),
    includeLocalHistory: () => ipcRenderer.invoke(CHANNELS.bridge.includeLocalHistory),
    watchRun: (runId: string, watcherId: string) => ipcRenderer.invoke(CHANNELS.bridge.watchRun, runId, watcherId),
    unwatchRun: (watcherId: string) => ipcRenderer.invoke(CHANNELS.bridge.unwatchRun, watcherId),
  },
  remoteBackends: {
    setToken: (id: string, token: string) =>
      ipcRenderer.invoke(CHANNELS.remoteBackends.setToken, id, token),
    getToken: (id: string) =>
      ipcRenderer.invoke(CHANNELS.remoteBackends.getToken, id),
    deleteToken: (id: string) =>
      ipcRenderer.invoke(CHANNELS.remoteBackends.deleteToken, id),
  },
  // Expose THIS desktop app as a backend (network / SSH / tailnet) — local-only control
  localBackend: {
    getStatus: () => ipcRenderer.invoke(CHANNELS.localBackend.getStatus),
    setRemoteAccess: (enabled: boolean, port?: number) =>
      ipcRenderer.invoke(CHANNELS.localBackend.setRemoteAccess, enabled, port),
    setLanAccess: (enabled: boolean) =>
      ipcRenderer.invoke(CHANNELS.localBackend.setLanAccess, enabled),
    setTailscaleHttps: (enabled: boolean, httpsPort?: number) =>
      ipcRenderer.invoke(
        CHANNELS.localBackend.setTailscaleHttps,
        enabled,
        httpsPort,
      ),
    setKeepAwakeForRemoteAccess: (enabled: boolean) =>
      ipcRenderer.invoke(
        CHANNELS.localBackend.setKeepAwakeForRemoteAccess,
        enabled,
      ),
    // Replace the owner token; clients using the old one are disconnected
    rotateToken: () => ipcRenderer.invoke(CHANNELS.localBackend.rotateToken),
    // Mint a one-use browser login without putting the owner token in its URL.
    createWebLogin: (baseUrl: string) =>
      ipcRenderer.invoke(CHANNELS.localBackend.createWebLogin, baseUrl),
    // Device pairing — mint a QR code; list, rename, revoke the devices that used one
    createPairingCode: () =>
      ipcRenderer.invoke(CHANNELS.localBackend.createPairingCode),
    listPairedDevices: () =>
      ipcRenderer.invoke(CHANNELS.localBackend.listPairedDevices),
    revokePairedDevice: (id: string) =>
      ipcRenderer.invoke(CHANNELS.localBackend.revokePairedDevice, id),
    renamePairedDevice: (id: string, name: string) =>
      ipcRenderer.invoke(CHANNELS.localBackend.renamePairedDevice, id, name),
    onPairedDevicesChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(CHANNELS.localBackend.pairedDevicesChanged, listener);
      return () =>
        ipcRenderer.removeListener(
          CHANNELS.localBackend.pairedDevicesChanged,
          listener,
        );
    },
  },
  // Projects operations
  projects: {
    // ── lifecycle ──
    list: () => ipcRenderer.invoke(CHANNELS.projects.list),
    get: (id: string) => ipcRenderer.invoke(CHANNELS.projects.get, id),
    listByAccount: (accountId: string) =>
      ipcRenderer.invoke(CHANNELS.projects.listByAccount, accountId),
    reorder: (payload: { accountId: string; orderedIds: string[] }) =>
      ipcRenderer.invoke(CHANNELS.projects.reorder, payload),
    findByRemoteOrigin: (accountId: string, remoteOrigin: string) =>
      ipcRenderer.invoke(CHANNELS.projects.findByRemoteOrigin, accountId, remoteOrigin),
    findOrCreate: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.projects.findOrCreate, payload),
    create: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.projects.create, payload),
    update: (id: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.projects.update, id, payload),
    remove: (id: string) => ipcRenderer.invoke(CHANNELS.projects.remove, id),
    delete: (id: string) => ipcRenderer.invoke(CHANNELS.projects.delete, id),
    archive: (id: string) => ipcRenderer.invoke(CHANNELS.projects.archive, id),
    listBranches: (id: string) =>
      ipcRenderer.invoke(CHANNELS.projects.listBranches, id),
  },
  // Non-developer Projects: organizational Collections for Work/Chat runs.
  atlas: {
    saveBookmark: (input: AtlasSaveBookmark) => ipcRenderer.invoke(CHANNELS.atlas.saveBookmark, input),
    enrichBookmark: (input: AtlasIdentity) => ipcRenderer.invoke(CHANNELS.atlas.enrichBookmark, input),
    listTags: (input: { accountId: string }) => ipcRenderer.invoke(CHANNELS.atlas.listTags, input),
    renameTag: (input: AtlasIdentity & { name: string }) => ipcRenderer.invoke(CHANNELS.atlas.renameTag, input),
    removeTag: (input: AtlasIdentity) => ipcRenderer.invoke(CHANNELS.atlas.removeTag, input),
    setTags: (input: AtlasIdentity & { tags: string[] }) => ipcRenderer.invoke(CHANNELS.atlas.setTags, input),
    getAutoTagging: (input: { accountId: string }) => ipcRenderer.invoke(CHANNELS.atlas.getAutoTagging, input),
    setAutoTagging: (input: { accountId: string; config: AtlasAutoTagging }) => ipcRenderer.invoke(CHANNELS.atlas.setAutoTagging, input),
    list: (options: AtlasListOptions) => ipcRenderer.invoke(CHANNELS.atlas.list, options),
    library: (options: AtlasLibraryOptions) => ipcRenderer.invoke(CHANNELS.atlas.library, options),
    generated: (options: AtlasGeneratedOptions) => ipcRenderer.invoke(CHANNELS.atlas.generated, options),
    get: (options: AtlasIdentity) => ipcRenderer.invoke(CHANNELS.atlas.get, options),
    createPage: (input: AtlasCreatePage) => ipcRenderer.invoke(CHANNELS.atlas.createPage, input),
    savePage: (input: AtlasSavePage) => ipcRenderer.invoke(CHANNELS.atlas.savePage, input),
    resolveFile: (options: AtlasIdentity) => ipcRenderer.invoke(CHANNELS.atlas.resolveFile, options),
    getRevision: (options: AtlasIdentity & { revisionId: string }) => ipcRenderer.invoke(CHANNELS.atlas.getRevision, options),
    resolveConflict: (input: AtlasResolveConflict) => ipcRenderer.invoke(CHANNELS.atlas.resolveConflict, input),
    revisions: (options: AtlasIdentity) => ipcRenderer.invoke(CHANNELS.atlas.revisions, options),
    restore: (input: AtlasRestorePage) => ipcRenderer.invoke(CHANNELS.atlas.restore, input),
    saveFile: (input: AtlasSaveFile) => ipcRenderer.invoke(CHANNELS.atlas.saveFile, input),
    uploadFile: (input: AtlasUploadFile) => ipcRenderer.invoke(CHANNELS.atlas.uploadFile, input),
    update: (input: AtlasUpdateItem) => ipcRenderer.invoke(CHANNELS.atlas.update, input),
    setMobileTrash: (input: AtlasMobileSetTrash) => ipcRenderer.invoke(CHANNELS.atlas.setMobileTrash, input),
    setCoverPreset: (input: AtlasSetCoverPreset) => ipcRenderer.invoke(CHANNELS.atlas.setCoverPreset, input),
    remove: (options: AtlasIdentity) => ipcRenderer.invoke(CHANNELS.atlas.remove, options),
  },
  collections: {
    list: (options: {
      accountId: string;
      includeArchived?: boolean;
    }) => ipcRenderer.invoke(CHANNELS.collections.list, options),
    get: (options: { id: string; accountId: string }) =>
      ipcRenderer.invoke(CHANNELS.collections.get, options),
    create: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.collections.create, payload),
    update: (options: { id: string; accountId: string }, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.collections.update, options, payload),
    reorder: (payload: { accountId: string; orderedIds: string[] }) =>
      ipcRenderer.invoke(CHANNELS.collections.reorder, payload),
    archive: (options: { id: string; accountId: string }) =>
      ipcRenderer.invoke(CHANNELS.collections.archive, options),
    unarchive: (options: { id: string; accountId: string }) =>
      ipcRenderer.invoke(CHANNELS.collections.unarchive, options),
    remove: (options: { id: string; accountId: string }) =>
      ipcRenderer.invoke(CHANNELS.collections.remove, options),
    listSources: (options: { accountId: string; collectionId: string }) =>
      ipcRenderer.invoke(CHANNELS.collections.listSources, options),
    addSource: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.collections.addSource, payload),
    removeSource: (payload: { accountId: string; id: string }) =>
      ipcRenderer.invoke(CHANNELS.collections.removeSource, payload),
  },
  // Space operations
  space: {
    getAll: () => ipcRenderer.invoke(CHANNELS.space.getAll),
    getById: (spaceId: string) => ipcRenderer.invoke(CHANNELS.space.getById, spaceId),
    create: (payload: unknown) => ipcRenderer.invoke(CHANNELS.space.create, payload),
    update: (spaceId: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.space.update, spaceId, payload),
    delete: (spaceId: string) => ipcRenderer.invoke(CHANNELS.space.delete, spaceId),
    archive: (spaceId: string) => ipcRenderer.invoke(CHANNELS.space.archive, spaceId),
    unarchive: (spaceId: string) => ipcRenderer.invoke(CHANNELS.space.unarchive, spaceId),
  },
  // App settings operations
  appSettings: {
    get: () => ipcRenderer.invoke(CHANNELS.appSettings.get),
    update: (patch: Record<string, unknown>) =>
      ipcRenderer.invoke(CHANNELS.appSettings.update, patch),
    onSpaceChanged: (
      callback: (data: { activeSpaceId: string | null }) => void,
    ) => {
      const listener = (_: any, data: { activeSpaceId: string | null }) =>
        callback(data);
      ipcRenderer.on(CHANNELS.space.changed, listener);
      return () => ipcRenderer.removeListener(CHANNELS.space.changed, listener);
    },
  },
  // macOS global window capture (local desktop only)
  appshots: {
    getStatus: () => ipcRenderer.invoke(CHANNELS.appshots.getStatus),
    configure: (configuration: AppshotsConfiguration) =>
      ipcRenderer.invoke(CHANNELS.appshots.configure, configuration),
    captureNow: () => ipcRenderer.invoke(CHANNELS.appshots.captureNow),
    consumePending: () =>
      ipcRenderer.invoke(CHANNELS.appshots.consumePending),
    acknowledge: (captureId: string) =>
      ipcRenderer.invoke(CHANNELS.appshots.acknowledge, captureId),
    deleteCapture: (captureName: string) =>
      ipcRenderer.invoke(CHANNELS.appshots.deleteCapture, captureName),
    requestAccessibility: () =>
      ipcRenderer.invoke(CHANNELS.appshots.requestAccessibility),
    openSystemSettings: (pane: AppshotsSystemSettingsPane) =>
      ipcRenderer.invoke(CHANNELS.appshots.openSystemSettings, pane),
    onCaptured: (callback: (capture: AppshotCapture) => void) => {
      const listener = (_event: unknown, capture: AppshotCapture) =>
        callback(capture);
      ipcRenderer.on(CHANNELS.appshots.captured, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.appshots.captured, listener);
    },
    onError: (callback: (message: string) => void) => {
      const listener = (_event: unknown, payload: { message?: unknown }) =>
        callback(
          typeof payload?.message === "string"
            ? payload.message
            : "Lens capture failed",
        );
      ipcRenderer.on(CHANNELS.appshots.error, listener);
      return () => ipcRenderer.removeListener(CHANNELS.appshots.error, listener);
    },
  },
  // On-device dictation. Absent where Apple's speech models are, which hides its controls.
  dictation: isDictationSupported(process.platform, process.getSystemVersion()) ? {
    start: (request: DictationStart): Promise<ServiceResponse<void>> =>
      ipcRenderer.invoke(CHANNELS.dictation.start, request),
    stop: (id: string): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.dictation.stop, id),
    cancel: (id: string): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.dictation.cancel, id),
    getLanguages: (): Promise<ServiceResponse<string[]>> => ipcRenderer.invoke(CHANNELS.dictation.getLanguages),
    onEvent: (callback: (event: DictationEvent) => void) => {
      const listener = (_: unknown, event: DictationEvent) => callback(event);
      ipcRenderer.on(CHANNELS.dictation.event, listener);
      return () => ipcRenderer.removeListener(CHANNELS.dictation.event, listener);
    },
  } : undefined,
  // In-app keyboard shortcuts (local desktop only; Lens remains separate).
  keyboardShortcuts: {
    get: () => ipcRenderer.invoke(CHANNELS.keyboardShortcuts.get),
    update: (input: {
      id: KeyboardShortcutId;
      binding: string | null;
    }) => ipcRenderer.invoke(CHANNELS.keyboardShortcuts.update, input),
    resetAll: () => ipcRenderer.invoke(CHANNELS.keyboardShortcuts.resetAll),
  } satisfies {
    get: () => Promise<unknown>;
    update: (input: {
      id: KeyboardShortcutId;
      binding: string | null;
    }) => Promise<unknown>;
    resetAll: () => Promise<unknown>;
  },
  // Provider operations
  providers: {
    getAll: () => ipcRenderer.invoke(CHANNELS.providers.getAll),
    getById: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getById, id),
    getByKind: (kind: "llm_runtime" | "agent_runtime") =>
      ipcRenderer.invoke(CHANNELS.providers.getByKind, kind),
    getEnabled: () => ipcRenderer.invoke(CHANNELS.providers.getEnabled),
    create: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.providers.create, payload),
    update: (id: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.providers.update, id, payload),
    updateRunSettings: (
      id: string,
      patch: {
        effortLevel?: string;
        permissionMode?: string;
        fastMode?: boolean;
        goalMode?: boolean;
        planMode?: boolean;
      },
    ) => ipcRenderer.invoke(CHANNELS.providers.updateRunSettings, id, patch),
    delete: (id: string) => ipcRenderer.invoke(CHANNELS.providers.delete, id),
    enable: (id: string) => ipcRenderer.invoke(CHANNELS.providers.enable, id),
    disable: (id: string) => ipcRenderer.invoke(CHANNELS.providers.disable, id),
    getModels: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getModels, id),
    // Fired when async model-capability discovery enriches a provider's model
    // list (e.g. Cursor per-model effort levels). Renderer refetches models.
    onModelsUpdated: (callback: (data: { providerId: string }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.providers.modelsUpdated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.providers.modelsUpdated, listener);
    },
    getCommands: (id: string, workspacePath?: string) =>
      ipcRenderer.invoke(CHANNELS.providers.getCommands, id, workspacePath),
    getSkills: (id: string, workspacePath?: string) => ipcRenderer.invoke(CHANNELS.providers.getSkills, id, workspacePath),
    onSkillsUpdated: (callback: (data: { providerId: string }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.providers.skillsUpdated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.providers.skillsUpdated, listener);
    },
    getRateLimits: (id: string, mode?: RateLimitReadMode) =>
      ipcRenderer.invoke(CHANNELS.providers.getRateLimits, id, ...(mode ? [mode] : [])),
    getRealtimeVoices: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getRealtimeVoices, id),
    getCodexPermissions: (id: string, cwd?: string) => ipcRenderer.invoke(CHANNELS.providers.getCodexPermissions, id, cwd),
    listCodexHooks: (workspaceId?: string) => ipcRenderer.invoke(CHANNELS.providers.listCodexHooks, workspaceId),
    setCodexHookEnabled: (input: SetCodexHookEnabledInput) => ipcRenderer.invoke(CHANNELS.providers.setCodexHookEnabled, input),
    getCodexMemorySettings: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getCodexMemorySettings, id),
    setCodexMemorySetting: (id: string, setting: "memoriesEnabled" | "allowToolAssistedChats", enabled: boolean) =>
      ipcRenderer.invoke(CHANNELS.providers.setCodexMemorySetting, id, setting, enabled),
    resetCodexMemories: (id: string) => ipcRenderer.invoke(CHANNELS.providers.resetCodexMemories, id),
    consumeRateLimitResetCredit: (id: string, params: unknown) =>
      ipcRenderer.invoke(CHANNELS.providers.consumeRateLimitResetCredit, id, params),
    // Fired when the provider streams a fresh rate-limit snapshot during a run
    // (Codex `account/rateLimits/updated`). Carries the mapped snapshot so the
    // renderer can patch its cache without a round-trip.
    onRateLimitsUpdated: (callback: (data: { providerId: string; rateLimits: unknown }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.providers.rateLimitsUpdated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.providers.rateLimitsUpdated, listener);
    },
    // Thread goal controls (Codex `thread/goal/*`), keyed by runId.
    setGoal: (id: string, runId: string, params: GoalSetParams) =>
      ipcRenderer.invoke(CHANNELS.providers.setGoal, id, runId, params),
    getGoal: (id: string, runId: string) => ipcRenderer.invoke(CHANNELS.providers.getGoal, id, runId),
    clearGoal: (id: string, runId: string, origin?: GoalMutationOrigin) => ipcRenderer.invoke(CHANNELS.providers.clearGoal, id, runId, origin),
    // Fired when a thread goal changes (set/updated/cleared); goal === null on clear.
    onGoalUpdated: (callback: (data: { providerId: string; runId: string | null; goal: unknown }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.providers.goalUpdated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.providers.goalUpdated, listener);
    },
    getAccountInfo: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getAccountInfo, id),
    updateCli: (id: string) => ipcRenderer.invoke(CHANNELS.providers.updateCli, id),
    getPlugins: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getPlugins, id),
    getInstalledPlugins: (id: string) => ipcRenderer.invoke(CHANNELS.providers.getInstalledPlugins, id),
    getConnectors: (id: string, forceRefresh?: boolean) =>
      ipcRenderer.invoke(CHANNELS.providers.getConnectors, id, forceRefresh),
    startConnectorOAuth: (id: string, serverName: string) =>
      ipcRenderer.invoke(CHANNELS.providers.startConnectorOAuth, id, serverName),
    onConnectorsUpdated: (callback: (data: ProviderConnectorsUpdatedEvent) => void) => {
      const listener = (_: any, data: ProviderConnectorsUpdatedEvent) => callback(data);
      ipcRenderer.on(CHANNELS.providers.connectorsUpdated, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.providers.connectorsUpdated, listener);
    },
    readPlugin: (id: string, pluginName: string, marketplacePath: string, pluginId?: string) =>
      ipcRenderer.invoke(CHANNELS.providers.readPlugin, id, pluginName, marketplacePath, pluginId),
    installPlugin: (id: string, pluginId: string, scope?: string) => ipcRenderer.invoke(CHANNELS.providers.installPlugin, id, pluginId, scope),
    uninstallPlugin: (id: string, pluginId: string) => ipcRenderer.invoke(CHANNELS.providers.uninstallPlugin, id, pluginId),
    setPluginEnabled: (id: string, pluginId: string, enabled: boolean) => ipcRenderer.invoke(CHANNELS.providers.setPluginEnabled, id, pluginId, enabled),
    updatePlugin: (id: string, pluginId: string) => ipcRenderer.invoke(CHANNELS.providers.updatePlugin, id, pluginId),
    detectInstalled: () => ipcRenderer.invoke(CHANNELS.providers.detectInstalled),
  },
  // Tool calls operations
  toolCalls: {
    getByRun: (runId: string) =>
      ipcRenderer.invoke(CHANNELS.toolCalls.getByRun, runId),
    getByAccount: (accountId: string, limit?: number) =>
      ipcRenderer.invoke(CHANNELS.toolCalls.getByAccount, accountId, limit),
    create: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.toolCalls.create, payload),
    update: (id: number, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.toolCalls.update, id, payload),
    start: (id: number) => ipcRenderer.invoke(CHANNELS.toolCalls.start, id),
    complete: (id: number, output: unknown, latencyMs?: number) =>
      ipcRenderer.invoke(CHANNELS.toolCalls.complete, id, output, latencyMs),
    fail: (id: number, error: string) =>
      ipcRenderer.invoke(CHANNELS.toolCalls.fail, id, error),
  },
  // Workspace aggregate (workspaces and diffs)
  // See ADR-0001. Old per-table namespaces below are retained through Phase 3
  // of the consolidation and will be removed once renderer migration completes.
  workspace: {
    // ── lifecycle ──
    list: () => ipcRenderer.invoke(CHANNELS.workspace.list),
    listArchived: () => ipcRenderer.invoke(CHANNELS.workspace.listArchived),
    get: (id: string) => ipcRenderer.invoke(CHANNELS.workspace.get, id),
    listByAccount: (accountId: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.listByAccount, accountId),
    reorder: (payload: { accountId: string; orderedIds: string[] }) =>
      ipcRenderer.invoke(CHANNELS.workspace.reorder, payload),
    setPinned: (payload: { id: string; accountId: string; pinned: boolean }) =>
      ipcRenderer.invoke(CHANNELS.workspace.setPinned, payload),
    listGitStates: () =>
      ipcRenderer.invoke(CHANNELS.workspace.listGitStates),
    getByRootPath: (accountId: string, rootPath: string) =>
      ipcRenderer.invoke(
        CHANNELS.workspace.getByRootPath,
        accountId,
        rootPath,
      ),
    create: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.workspace.create, payload),
    createFromSource: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.workspace.createFromSource, payload),
    retrySetup: (payload: RetryWorkspaceSetupPayload): Promise<ServiceResponse<void>> =>
      ipcRenderer.invoke(CHANNELS.workspace.retrySetup, payload),
    worktreeProgress: (payload: WorktreeProgressRequest): Promise<ServiceResponse<WorktreeProgress | null>> =>
      ipcRenderer.invoke(CHANNELS.workspace.worktreeProgress, payload),
    cancelWorktree: (payload: CancelWorktreePayload): Promise<ServiceResponse<boolean>> =>
      ipcRenderer.invoke(CHANNELS.workspace.cancelWorktree, payload),
    cancelClone: (payload: CancelWorkspaceClonePayload): Promise<ServiceResponse<boolean>> =>
      ipcRenderer.invoke(CHANNELS.workspace.cancelClone, payload),
    update: (id: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.workspace.update, id, payload),
    delete: (id: string, options?: { removeWorktree?: boolean }) =>
      ipcRenderer.invoke(CHANNELS.workspace.delete, id, options),
    archive: (id: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.archive, id),
    unarchive: (id: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.unarchive, id),
    // ── git operations (see CONTEXT.md "Workspace git operations") ──
    createBranch: (id: string, branch: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.createBranch, id, branch),
    renameBranch: (id: string, newBranchName: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.renameBranch, id, newBranchName),
    switchBranch: (id: string, branch: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.switchBranch, id, branch),
    discardPaths: (id: string, paths: string[]) =>
      ipcRenderer.invoke(CHANNELS.workspace.discardPaths, id, paths),
    selectDirectory: () =>
      ipcRenderer.invoke(CHANNELS.workspace.selectDirectory),
    onScriptComplete: (
      callback: (data: {
        workspaceId: string;
        script: "setup" | "archive";
        success: boolean;
        error?: string;
      }) => void,
    ) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.workspace.scriptComplete, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.workspace.scriptComplete, listener);
    },
    onGitStateChanged: (
      callback: (data: {
        workspaceId: string;
        branch: string | null;
        pathExists: boolean;
      }) => void,
    ) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.workspace.gitStateChanged, listener);
      return () =>
        ipcRenderer.removeListener(
          CHANNELS.workspace.gitStateChanged,
          listener,
        );
    },
    // ── diffs ──
    listDiffs: (workspaceId: string, limit?: number) =>
      ipcRenderer.invoke(CHANNELS.workspace.listDiffs, workspaceId, limit),
    getLatestDiff: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.getLatestDiff, workspaceId),
    getLatestDiffSummary: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.getLatestDiffSummary, workspaceId),
    getDiffByRun: (runId: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.getDiffByRun, runId),
    deleteLatestDiff: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.deleteLatestDiff, workspaceId),
    resyncDiff: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.workspace.resyncDiff, workspaceId),
  },
  // Runs operations
  runs: {
    listArchived: () => ipcRenderer.invoke(CHANNELS.runs.listArchived),
    /** Runs with a live session right now, across every space and workspace. */
    listActive: () => ipcRenderer.invoke(CHANNELS.runs.listActive),
    listRecent: (options: RunExperienceOptions) =>
      ipcRenderer.invoke(CHANNELS.runs.listRecent, options),
    getAll: (limit?: number) => ipcRenderer.invoke(CHANNELS.runs.getAll, limit),
    getById: (id: string) => ipcRenderer.invoke(CHANNELS.runs.getById, id),
    getExecutionRoot: (runId: string) =>
      ipcRenderer.invoke(CHANNELS.runs.getExecutionRoot, runId),
    readTextFile: (payload: import("@mains/contracts/runs").ReadRunTextFilePayload): Promise<ServiceResponse<import("@mains/contracts/runs").RunTextFile>> =>
      ipcRenderer.invoke(CHANNELS.runs.readTextFile, payload),
    listOutputFiles: (runId: string) =>
      ipcRenderer.invoke(CHANNELS.runs.listOutputFiles, runId),
    getByAccount: (accountId: string, limit?: number) =>
      ipcRenderer.invoke(CHANNELS.runs.getByAccount, accountId, limit),
    getByWorkspace: (
      workspaceId: string,
      options?: WorkspaceRunListOptions,
    ) => ipcRenderer.invoke(CHANNELS.runs.getByWorkspace, workspaceId, options),
    getByStatus: (
      accountId: string,
      status: "queued" | "running" | "succeeded" | "failed" | "canceled",
    ) => ipcRenderer.invoke(CHANNELS.runs.getByStatus, accountId, status),
    create: (payload: unknown) => ipcRenderer.invoke(CHANNELS.runs.create, payload),
    update: (id: string, payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.runs.update, id, payload),
    moveToCollection: (payload: {
      runId: string;
      accountId: string;
      collectionId: string | null;
    }) => ipcRenderer.invoke(CHANNELS.runs.moveToCollection, payload),
    setPinned: (payload: {
      runId: string;
      accountId: string;
      pinned: boolean;
    }) => ipcRenderer.invoke(CHANNELS.runs.setPinned, payload),
    start: (id: string) => ipcRenderer.invoke(CHANNELS.runs.start, id),
    complete: (id: string) => ipcRenderer.invoke(CHANNELS.runs.complete, id),
    fail: (id: string, error: string) =>
      ipcRenderer.invoke(CHANNELS.runs.fail, id, error),
    cancel: (id: string) => ipcRenderer.invoke(CHANNELS.runs.cancel, id),
    delete: (id: string) => ipcRenderer.invoke(CHANNELS.runs.delete, id),
    archive: (id: string) => ipcRenderer.invoke(CHANNELS.runs.archive, id),
    unarchive: (id: string) =>
      ipcRenderer.invoke(CHANNELS.runs.unarchive, id),
    // New methods for executing work runs
    getDetails: (runId: string) => ipcRenderer.invoke(CHANNELS.runs.getDetails, runId),
    getHistory: (payload: import("@mains/contracts/runs").ReadRunHistoryPayload): Promise<ServiceResponse<import("@mains/backend/modules/runs").RunHistoryPage>> =>
      ipcRenderer.invoke(CHANNELS.runs.getHistory, payload),
    getShare: (runId: string, includeFiles?: boolean, includeMedia?: boolean): Promise<ServiceResponse<import("@mains/contracts/conversation-share").ConversationShare>> =>
      ipcRenderer.invoke(CHANNELS.runs.getShare, runId, includeFiles, includeMedia),
    createShare: (payload: import("@mains/contracts/conversation-share").CreateConversationSharePayload): Promise<ServiceResponse<{ id: string }>> =>
      ipcRenderer.invoke(CHANNELS.runs.createShare, payload),
    revokeShare: (payload: import("@mains/contracts/conversation-share").ConversationShareTarget): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.runs.revokeShare, payload),
    previewHandoff: (runId: string): Promise<ServiceResponse<import("@mains/contracts/run-handoff").RunHandoffPreview>> =>
      ipcRenderer.invoke(CHANNELS.runs.previewHandoff, runId),
    handoffInPlace: (payload: import("@mains/contracts/run-handoff").HandoffInPlacePayload) =>
      ipcRenderer.invoke(CHANNELS.runs.handoffInPlace, payload),
    startHandoff: (payload: import("@mains/contracts/run-handoff").StartRunHandoffPayload): Promise<ServiceResponse<import("@mains/contracts/run-handoff").StartRunHandoffResponse>> =>
      ipcRenderer.invoke(CHANNELS.runs.startHandoff, payload),
    execute: (payload: {
      sideChatParentId?: string;
      clientPromptId?: string;
      worktreeAttemptId?: string;
      accountId: string;
      workspaceId?: string;
      collectionId?: string;
      spaceId?: string;
      /** Run-local experience; omitting it uses the Space's saved mode. */
      mode?: ModeId;
      providerId: string;
      goal: string;
      model?: string;
      conversationSettings?: ConversationSettings;
      systemPrompt?: string;
      initialContext?: Array<{
        kind: "file" | "diff" | "selection" | "note";
        ref?: string;
        content?: string;
        metadata?: Record<string, unknown>;
      }>;
      configSnapshot?: Record<string, unknown>;
      additionalDirectories?: string[];
      toolPolicySnapshot?: Record<string, unknown>;
      attachments?: Array<{ name: string; type: string; data?: string; sourcePath?: string; mimeType: string }>;
      contextIssues?: Array<{ provider: string; number?: number | null; title: string; body?: string | null }>;
      contextSignals?: Array<{ source: string; level: string; category: string; title: string; body?: string | null; stackTrace?: string | null; eventCount?: number }>;
      contextFiles?: Array<{ path: string; type?: "file" | "directory" }>;
      contextSkills?: Array<{ name: string; path?: string; mentionPath?: string; displayName?: string; description?: string; shortDescription?: string; iconSmall?: string; iconLarge?: string; brandColor?: string; scope?: string }>;
    }) => ipcRenderer.invoke(CHANNELS.runs.execute, payload),
    abort: (runId: string) => ipcRenderer.invoke(CHANNELS.runs.abort, runId),
    getToolCalls: (runId: string, sinceUpdatedAt?: Date) =>
      ipcRenderer.invoke(CHANNELS.runToolCalls.getByRun, runId, sinceUpdatedAt),
    getToolOutput: (runId: string, toolId: number): Promise<ServiceResponse<{ output: unknown }>> =>
      ipcRenderer.invoke(CHANNELS.runToolCalls.getOutput, runId, toolId),
    // Session resume methods
    continue: (payload: {
      clientUserMessageId?: string;
      clientPromptId?: string;
      runId: string;
      accountId: string;
      message: string;
      model?: string;
      conversationSettings?: ConversationSettings;
      additionalDirectories?: string[];
      additionalContext?: Array<{
        kind: "file" | "diff" | "selection" | "note";
        ref?: string;
        content?: string;
        metadata?: Record<string, unknown>;
      }>;
      attachments?: Array<{ name: string; type: string; data?: string; sourcePath?: string; mimeType: string }>;
      contextIssues?: Array<{ provider: string; number?: number | null; title: string; body?: string | null }>;
      contextSignals?: Array<{ source: string; level: string; category: string; title: string; body?: string | null; stackTrace?: string | null; eventCount?: number }>;
      contextFiles?: Array<{ path: string; type?: "file" | "directory" }>;
      contextSkills?: Array<{ name: string; path?: string; mentionPath?: string; displayName?: string; description?: string; shortDescription?: string; iconSmall?: string; iconLarge?: string; brandColor?: string; scope?: string }>;
    }) => ipcRenderer.invoke(CHANNELS.runs.continue, payload),
    steer: (payload: RunSteerPayload) => ipcRenderer.invoke(CHANNELS.runs.steer, payload),
    compactContext: (payload: RunCompactContextPayload): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.runs.compactContext, payload),
    inputStatus: (payload: RunInputStatusPayload) => ipcRenderer.invoke(CHANNELS.runs.inputStatus, payload),
    decidePlan: (payload: PlanDecisionPayload): Promise<ServiceResponse<PlanDecisionResult>> => ipcRenderer.invoke(CHANNELS.runs.decidePlan, payload),
    answerAsyncQuestions: (payload: AnswerAsyncQuestionsPayload): Promise<ServiceResponse<AnswerAsyncQuestionsResponse>> => ipcRenderer.invoke(CHANNELS.runs.answerAsyncQuestions, payload),
    dismissAsyncQuestions: (payload: DismissAsyncQuestionsPayload): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.runs.dismissAsyncQuestions, payload),
    createRealtimeConversation: (payload: CreateRealtimeConversationPayload): Promise<ServiceResponse<CreateRealtimeConversationResponse>> => ipcRenderer.invoke(CHANNELS.runs.createRealtimeConversation, payload),
    startRealtime: (payload: RunRealtimeStartPayload): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.runs.startRealtime, payload),
    stopRealtime: (payload: RunRealtimeStopPayload): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.runs.stopRealtime, payload),
    onRealtimeEvent: (callback: (event: RunRealtimeEvent) => void) => {
      const listener = (_: unknown, event: RunRealtimeEvent) => callback(event);
      ipcRenderer.on(CHANNELS.runs.realtimeEvent, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.realtimeEvent, listener);
    },
    canResume: (runId: string) => ipcRenderer.invoke(CHANNELS.runs.canResume, runId),
    fork: (payload: import("@mains/contracts/runs").ForkRunPayload & {
      additionalContext?: Array<{
        kind: "file" | "diff" | "selection" | "note";
        ref?: string;
        content?: string;
        metadata?: Record<string, unknown>;
      }>;
      attachments?: Array<{ name: string; type: string; data?: string; sourcePath?: string; mimeType: string }>;
    }) => ipcRenderer.invoke(CHANNELS.runs.fork, payload),
    executeReview: (payload: {
      accountId: string;
      workspaceId: string;
      spaceId?: string;
      mode?: ModeId;
      providerId: string;
      target: {
        type: "uncommittedChanges" | "baseBranch" | "commit" | "custom";
        branch?: string;
        sha?: string;
        title?: string;
        instructions?: string;
      };
      model?: string;
      conversationSettings?: ConversationSettings;
      systemPrompt?: string;
      configSnapshot?: Record<string, unknown>;
      toolPolicySnapshot?: Record<string, unknown>;
    }) => ipcRenderer.invoke(CHANNELS.runs.executeReview, payload),
    deleteSession: (runId: string) =>
      ipcRenderer.invoke(CHANNELS.runs.deleteSession, runId),
    // Interactive tool approval
    onToolApprovalRequest: (callback: (request: any) => void) => {
      const listener = (_: any, request: any) => callback(request);
      ipcRenderer.on(CHANNELS.runs.toolApprovalRequest, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.runs.toolApprovalRequest, listener);
    },
    onToolApprovalResolved: (
      callback: (payload: { requestId: string }) => void,
    ) => {
      const listener = (_: any, payload: { requestId: string }) =>
        callback(payload);
      ipcRenderer.on(CHANNELS.runs.toolApprovalResolved, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.runs.toolApprovalResolved, listener);
    },
    listPendingApprovals: (runId?: string) =>
      ipcRenderer.invoke(CHANNELS.runs.listPendingApprovals, runId),
    respondToolApproval: (response: {
      requestId: string;
      approved: boolean;
      answer?: string;
    }) => ipcRenderer.invoke(CHANNELS.runs.toolApprovalResponse, response),
    // Streaming events (ephemeral — pushed from main, not persisted)
    onStreamingEvent: (callback: (data: { runId: string; event: { type: string; kind: string; content?: string; metadata?: Record<string, unknown>; streamId?: string }; ts: number }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.runs.ephemeralEvent, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.ephemeralEvent, listener);
    },
    // Live context-window usage snapshots (ephemeral — pushed as the turn advances, not persisted).
    onContextUsage: (
      callback: (data: {
        runId: string;
        event: {
          type: "context_usage";
          totalTokens: number;
          maxTokens: number;
          percentage: number;
          model?: string;
          isAutoCompactEnabled?: boolean;
          autoCompactThreshold?: number;
          categories?: {
            name: string;
            tokens: number;
            kind: "used" | "free" | "buffer" | "deferred";
          }[];
          ts?: number;
        };
        ts: number;
      }) => void,
    ) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.runs.contextUsage, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.contextUsage, listener);
    },
    // Fired after each persisted run event (log / tool_call / artifact / prompt_suggestion).
    // Renderer debounces and refetches run details — keeps the UI in sync without polling.
    onEventPersisted: (callback: (data: { runId: string; ts: number }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.runs.eventPersisted, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.eventPersisted, listener);
    },
    onPullRequestCreated: (callback: (data: RunPullRequestCreatedEvent) => void) => {
      const listener = (_: unknown, data: RunPullRequestCreatedEvent) => callback(data);
      ipcRenderer.on(CHANNELS.runs.pullRequestCreated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.pullRequestCreated, listener);
    },
    // Fired when a run's session starts ("running") and when it reaches a
    // terminal status (succeeded / failed / canceled).
    onStatusChanged: (callback: (data: { runId: string; status: string; ts: number }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.runs.statusChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.statusChanged, listener);
    },
    // Fired when a run row changes outside the status lifecycle (today: the
    // generated title landing). The chat sidebar refreshes on it.
    onUpdated: (callback: (data: { runId: string; ts: number }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.runs.updated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.updated, listener);
    },
    onChatSectionsChanged: (callback: (data: { accountId: string }) => void) => {
      const listener = (_: unknown, data: { accountId: string }) => callback(data);
      ipcRenderer.on(CHANNELS.runs.chatSectionsChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.chatSectionsChanged, listener);
    },
    // Fired after the workspace diff is recomputed (incrementally during a run
    // and once finally at completion). Renderer refetches the diff.
    onDiffUpdated: (callback: (data: { runId: string; workspaceId: string; ts: number }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.runs.diffUpdated, listener);
      return () => ipcRenderer.removeListener(CHANNELS.runs.diffUpdated, listener);
    },
  },
  // Run context operations
  runContext: {
    getByRun: (runId: string) =>
      ipcRenderer.invoke(CHANNELS.runContext.getByRun, runId),
    add: (payload: unknown) => ipcRenderer.invoke(CHANNELS.runContext.add, payload),
    remove: (id: number) => ipcRenderer.invoke(CHANNELS.runContext.remove, id),
  },
  // Run artifacts operations
  runArtifacts: {
    resolveFilePath: (payload: import("@mains/contracts/runs").ResolveArtifactPathPayload) =>
      ipcRenderer.invoke(CHANNELS.runArtifacts.resolveFilePath, payload),
    getByRun: (runId: string, sinceId?: number) =>
      ipcRenderer.invoke(CHANNELS.runArtifacts.getByRun, runId, sinceId),
    readAttachmentImage: (payload: import("@mains/contracts/runs").ReadAttachmentImagePayload) =>
      ipcRenderer.invoke(CHANNELS.runArtifacts.readAttachmentImage, payload),
    resolveAttachmentPath: (payload: import("@mains/contracts/runs").ResolveAttachmentPathPayload) =>
      ipcRenderer.invoke(CHANNELS.runArtifacts.resolveAttachmentPath, payload),
    readAttachmentFile: (payload: import("@mains/contracts/runs").ResolveAttachmentPathPayload) =>
      ipcRenderer.invoke(CHANNELS.runArtifacts.readAttachmentFile, payload),
    add: (payload: unknown) => ipcRenderer.invoke(CHANNELS.runArtifacts.add, payload),
    remove: (id: number) => ipcRenderer.invoke(CHANNELS.runArtifacts.remove, id),
  },
  // Run turns operations
  runTurns: {
    getByRun: (runId: string) => ipcRenderer.invoke(CHANNELS.runTurns.getByRun, runId),
    getChangesDiff: (runId: string, turnId: number) =>
      ipcRenderer.invoke(CHANNELS.runTurns.getChangesDiff, runId, turnId),
    undoChanges: (runId: string, turnId: number) =>
      ipcRenderer.invoke(CHANNELS.runTurns.undoChanges, runId, turnId),
  },
  // File explorer operations
  fileExplorer: {
    readDirectory: (options: {
      rootPath: string;
      depth?: number;
      includeHidden?: boolean;
      excludePatterns?: string[];
    }) => ipcRenderer.invoke(CHANNELS.fileExplorer.readDirectory, options),
    readDirectoryShallow: (
      dirPath: string,
      options?: { includeHidden?: boolean; excludePatterns?: string[] }
    ) => ipcRenderer.invoke(CHANNELS.fileExplorer.readDirectoryShallow, dirPath, options),
    getPathInfo: (targetPath: string) =>
      ipcRenderer.invoke(CHANNELS.fileExplorer.getPathInfo, targetPath),
    readFile: (filePath: string) =>
      ipcRenderer.invoke(CHANNELS.fileExplorer.readFile, filePath),
    /**
     * Read file text. Enforces regular-file, 2MB size limit, and binary
     * detection. No workspace boundary — the agent already has full
     * filesystem access so the renderer can preview anywhere.
     */
    readFileText: (options: {
      filePath: string;
      maxSizeBytes?: number;
    }) => ipcRenderer.invoke(CHANNELS.fileExplorer.readFileText, options),
    /**
     * Copy a readable file somewhere the user picks in the native save dialog.
     * Resolves to the saved path, or null when the dialog is cancelled.
     */
    saveFileAs: (sourcePath: string, suggestedName?: string) =>
      ipcRenderer.invoke(
        CHANNELS.fileExplorer.saveFileAs,
        sourcePath,
        suggestedName,
      ),
    /** Show the linked archive's source and let the user choose a destination. */
    saveExternalArchiveAs: (sourcePath: string): Promise<ServiceResponse<string | null>> =>
      ipcRenderer.invoke(CHANNELS.fileExplorer.saveExternalArchiveAs, sourcePath),
    /**
     * List directory contents for lazy loading.
     * Returns immediate children with hasChildren flag for directories.
     */
    listDir: (options: {
      dirPath: string;
      includeHidden?: boolean;
      excludePatterns?: string[];
    }) => ipcRenderer.invoke(CHANNELS.fileExplorer.listDir, options),
    searchFiles: (options: {
      rootPath: string;
      query: string;
      max?: number;
      includeHidden?: boolean;
      includeDirectories?: boolean;
      excludePatterns?: string[];
    }) => ipcRenderer.invoke(CHANNELS.fileExplorer.searchFiles, options),
    /**
     * Search file contents under a root with ripgrep (.gitignore applies).
     * Resolves to a ServiceResponse<TextSearchResult>.
     */
    searchText: (options: TextSearchQuery) =>
      ipcRenderer.invoke(CHANNELS.fileExplorer.searchText, options),
    /**
     * Overwrite an existing regular file with UTF-8 text. Same 2MB cap and
     * regular-file safeguards as readFileText; does not create new files.
     * Pass expectedMtimeMs to reject the write if the file changed on disk.
     */
    writeFileText: (options: WriteFileTextOptions) => ipcRenderer.invoke(CHANNELS.fileExplorer.writeFileText, options),
  },
  // NOTE: there is deliberately no `git` namespace — the git module is
  // main-process-internal. Renderer-triggered git effects are workspace/gitFlow
  // operations. See CONTEXT.md "git module".
  // Deterministic commit / push / PR flow (no chat agent)
  gitFlow: {
    /** Live branch + ahead/behind + pending +/- stats for the commit panel */
    getStatus: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.gitFlow.getStatus, workspaceId),
    /** Whole branch against its PR base, uncommitted work included; read live from git */
    getBranchDiff: (workspaceId: string): Promise<ServiceResponse<ReviewBranchDiff>> =>
      ipcRenderer.invoke(CHANNELS.gitFlow.getBranchDiff, workspaceId),
    /** The branch's own commits, or recent history when it has none */
    listCommits: (workspaceId: string): Promise<ServiceResponse<ReviewCommitList>> =>
      ipcRenderer.invoke(CHANNELS.gitFlow.listCommits, workspaceId),
    getCommitDiff: (workspaceId: string, sha: string): Promise<ServiceResponse<ReviewDiff>> =>
      ipcRenderer.invoke(CHANNELS.gitFlow.getCommitDiff, workspaceId, sha),
    /** Stage (+ optionally generate message) + commit, optionally pushing */
    commit: (payload: {
      workspaceId: string;
      operationId?: string;
      message?: string;
      includeUnstaged?: boolean;
      providerId?: string;
      push?: boolean;
    }) => ipcRenderer.invoke(CHANNELS.gitFlow.commit, payload),
    /** Push the current branch (standalone Push action) */
    push: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.gitFlow.push, workspaceId),
    /** Fetch + fast-forward the current branch from its upstream */
    pull: (workspaceId: string) =>
      ipcRenderer.invoke(CHANNELS.gitFlow.pull, workspaceId),
    /** Push (idempotent) then create a PR via gh, generating title/body if blank */
    createPr: (payload: CreatePrPayload): Promise<ServiceResponse<CreatePrResult>> =>
      ipcRenderer.invoke(CHANNELS.gitFlow.createPr, payload),
    stagePrAttachment: (payload: PrAttachmentChunk): Promise<ServiceResponse<{ uploadId: string }>> =>
      ipcRenderer.invoke(CHANNELS.gitFlow.stagePrAttachment, payload),
    discardPrAttachments: (workspaceId: string, ids: string[]): Promise<ServiceResponse<void>> =>
      ipcRenderer.invoke(CHANNELS.gitFlow.discardPrAttachments, workspaceId, ids),
    /** Headless one-shot commit-message generation */
    generateCommitMessage: (payload: {
      workspaceId: string;
      providerId: string;
      includeUnstaged?: boolean;
    }) => ipcRenderer.invoke(CHANNELS.gitFlow.generateCommitMessage, payload),
    /** Headless one-shot PR title/body generation */
    generatePrBody: (payload: {
      workspaceId: string;
      providerId: string;
      base?: string;
    }) => ipcRenderer.invoke(CHANNELS.gitFlow.generatePrBody, payload),
  },
  // Terminal operations
  terminal: {
    create: (payload: TerminalCreateOptions): Promise<ServiceResponse<TerminalSnapshot>> =>
      ipcRenderer.invoke(CHANNELS.terminal.create, payload),
    attach: (id: string): Promise<ServiceResponse<TerminalSnapshot>> => ipcRenderer.invoke(CHANNELS.terminal.attach, id),
    list: (): Promise<ServiceResponse<TerminalSession[]>> => ipcRenderer.invoke(CHANNELS.terminal.list),
    write: (id: string, data: string, options?: TerminalWriteOptions) =>
      ipcRenderer.invoke(CHANNELS.terminal.write, id, data, options),
    resize: (id: string, cols: number, rows: number, instanceId?: string) =>
      ipcRenderer.invoke(CHANNELS.terminal.resize, id, cols, rows, instanceId),
    destroy: (id: string, instanceId?: string) => ipcRenderer.invoke(CHANNELS.terminal.destroy, id, instanceId),
    destroyIdle: (workspaceId: string): Promise<ServiceResponse<string[]>> =>
      ipcRenderer.invoke(CHANNELS.terminal.destroyIdle, workspaceId),
    onData: (callback: (data: TerminalDataEvent) => void) => {
      const listener = (_: any, data: TerminalDataEvent) =>
        callback(data);
      ipcRenderer.on(CHANNELS.terminal.data, listener);
      return () => ipcRenderer.removeListener(CHANNELS.terminal.data, listener);
    },
    onExit: (callback: (data: TerminalExitEvent) => void) => {
      const listener = (_: unknown, data: TerminalExitEvent) => callback(data);
      ipcRenderer.on(CHANNELS.terminal.exit, listener);
      return () => ipcRenderer.removeListener(CHANNELS.terminal.exit, listener);
    },
    onChanged: (callback: () => void) => {
      ipcRenderer.on(CHANNELS.terminal.changed, callback);
      return () => ipcRenderer.removeListener(CHANNELS.terminal.changed, callback);
    },
  },
  platform: {
    homedir: os.homedir(),
    os: process.platform,
  },
  imageProxy: {
    sign: (absPath: string, maxSide?: LocalImagePreviewSize) => ipcRenderer.invoke(CHANNELS.imageProxy.sign, absPath, maxSide),
  },
  documents: {
    sign: (absPath: string) => ipcRenderer.invoke(CHANNELS.documents.sign, absPath),
  },
  visualizations: {
    sign: (absPath: string) => ipcRenderer.invoke(CHANNELS.visualizations.sign, absPath),
  },
  mcpApps: {
    listEntrypoints: (payload: { providerId: string }) =>
      ipcRenderer.invoke(CHANNELS.mcpApps.listEntrypoints, payload),
    openExtension: (payload: { providerId: string; entrypointId: string }) =>
      ipcRenderer.invoke(CHANNELS.mcpApps.openExtension, payload),
    closeExtension: (payload: { sessionId: string }) =>
      ipcRenderer.invoke(CHANNELS.mcpApps.closeExtension, payload),
    readResource: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.mcpApps.readResource, payload),
    callTool: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.mcpApps.callTool, payload),
    sendMessage: (payload: unknown) =>
      ipcRenderer.invoke(CHANNELS.mcpApps.sendMessage, payload),
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke(CHANNELS.shell.openExternal, url),
    openPath: (path: string) => ipcRenderer.invoke(CHANNELS.shell.openPath, path),
    showItemInFolder: (path: string) => ipcRenderer.invoke(CHANNELS.shell.showItemInFolder, path),
    openInApp: (appId: string, path: string) => ipcRenderer.invoke(CHANNELS.shell.openInApp, appId, path),
    getInstalledApps: () => ipcRenderer.invoke(CHANNELS.shell.getInstalledApps),
    getMentionableApps: (query: string) =>
      ipcRenderer.invoke(CHANNELS.shell.getMentionableApps, query),
    getAppsForFile: (filePath: string) =>
      ipcRenderer.invoke(CHANNELS.shell.getAppsForFile, filePath),
    openFileWithBundle: (filePath: string, bundleId: string) =>
      ipcRenderer.invoke(CHANNELS.shell.openFileWithBundle, filePath, bundleId),
  },
  stats: {
    getConsumption: (query?: DashboardQuery) => ipcRenderer.invoke(CHANNELS.stats.getConsumption, query),
    getDashboard: (query?: DashboardQuery | ProviderFilter) => ipcRenderer.invoke(CHANNELS.stats.getDashboard, query),
  },
  app: {
    quit: () => ipcRenderer.invoke(CHANNELS.app.quit),
    getDockIcon: (): Promise<ServiceResponse<AppIconId>> =>
      ipcRenderer.invoke(CHANNELS.app.getDockIcon),
    setDockIcon: (id: AppIconId): Promise<ServiceResponse<AppIconId>> =>
      ipcRenderer.invoke(CHANNELS.app.setDockIcon, id),
    // A notification or the menu bar asked the window for something: collect it.
    onWindowRequest: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(CHANNELS.app.windowRequest, listener);
      return () => ipcRenderer.removeListener(CHANNELS.app.windowRequest, listener);
    },
    consumeWindowRequest: () =>
      ipcRenderer.invoke(CHANNELS.app.consumeWindowRequest),
    setUnsavedChanges: (hasChanges: boolean) =>
      ipcRenderer.invoke(CHANNELS.app.setUnsavedChanges, hasChanges),
    setMenuBarIconVisible: (visible: boolean) =>
      ipcRenderer.invoke(CHANNELS.app.setMenuBarIconVisible, visible),
    setThemeSource: (theme: "system" | "light" | "dark") =>
      ipcRenderer.invoke(CHANNELS.app.setThemeSource, theme),
    setWindowAppearance: (appearance: WindowAppearance): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.app.setWindowAppearance, appearance),
    showNewMenu: (request: NewMenuRequest | null): Promise<ServiceResponse<number | null>> =>
      ipcRenderer.invoke(CHANNELS.app.showNewMenu, request),
    commandMenu: process.platform === "darwin" ? {
      present: (request: NativeCommandMenuRequest): Promise<ServiceResponse<boolean>> =>
        ipcRenderer.invoke(CHANNELS.app.commandMenu, request),
      onEvent: (callback: (event: NativeCommandMenuEvent) => void) => {
        const listener = (_: unknown, event: NativeCommandMenuEvent) => callback(event);
        ipcRenderer.on(CHANNELS.app.commandMenuEvent, listener);
        return () => ipcRenderer.removeListener(CHANNELS.app.commandMenuEvent, listener);
      },
    } : undefined,
    setNavigationRailGlass: process.platform === "darwin" && parseInt(process.getSystemVersion(), 10) >= 26
      ? (frame: NavigationRailGlassFrame | null): Promise<ServiceResponse<boolean>> =>
        ipcRenderer.invoke(CHANNELS.app.setNavigationRailGlass, frame)
      : undefined,
    showDropdown: (request: NativeDropdownRequest): Promise<ServiceResponse<number | null>> =>
      ipcRenderer.invoke(CHANNELS.app.showDropdown, request),
    capturePane: (rect: Electron.Rectangle): Promise<ServiceResponse<string | null>> =>
      ipcRenderer.invoke(CHANNELS.app.capturePane, rect),
    setOnboardingWindow: (onboarding: boolean, contentReady = true): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.app.setOnboardingWindow, onboarding, contentReady),
    onFlushAndQuit: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(CHANNELS.app.flushAndQuit, listener);
      return () => ipcRenderer.removeListener(CHANNELS.app.flushAndQuit, listener);
    },
    onFullscreenChange: (callback: (isFullscreen: boolean) => void) => {
      let acceptSnapshot = true;
      const listener = (_: unknown, isFullscreen: boolean) => {
        acceptSnapshot = false;
        callback(isFullscreen);
      };
      ipcRenderer.on(CHANNELS.app.fullscreenChange, listener);
      // A remounted shell or a reload can miss the enter/leave event. Subscribe
      // first, then seed the current state without overwriting a newer event.
      void ipcRenderer.invoke(CHANNELS.app.getFullscreen).then((result: ServiceResponse<boolean>) => {
        if (acceptSnapshot && result.success && typeof result.data === "boolean") callback(result.data);
      }).catch(() => { /* Native changes remain available if the window closes during the read. */ });
      return () => {
        acceptSnapshot = false;
        ipcRenderer.removeListener(CHANNELS.app.fullscreenChange, listener);
      };
    },
  },
  updates: {
    checkForUpdates: () => ipcRenderer.invoke(CHANNELS.updates.check),
    downloadUpdate: () => ipcRenderer.invoke(CHANNELS.updates.download),
    quitAndInstall: () => ipcRenderer.invoke(CHANNELS.updates.quitAndInstall),
    getStatus: () => ipcRenderer.invoke(CHANNELS.updates.getStatus),
    onStatusChange: (callback: (data: any) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.updates.status, listener);
      return () => ipcRenderer.removeListener(CHANNELS.updates.status, listener);
    },
  },

  // Embedded browser panel operations
  browserChat: {
    updateWindow: (state: BrowserChatWindowState) =>
      ipcRenderer.invoke(CHANNELS.browser.chatUpdateWindow, state),
    publishContext: (context: BrowserChatContext | null) =>
      ipcRenderer.invoke(CHANNELS.browser.chatPublishContext, context),
    getContext: () => ipcRenderer.invoke(CHANNELS.browser.chatGetContext),
    postAction: (action: BrowserChatAction) =>
      ipcRenderer.invoke(CHANNELS.browser.chatPostAction, action),
    setInteractive: (interactive: boolean) =>
      ipcRenderer.invoke(CHANNELS.browser.chatSetInteractive, interactive),
    setOverlayInteractive: (interactive: boolean) =>
      ipcRenderer.invoke(CHANNELS.browser.chatSetOverlayInteractive, interactive),
    onContext: (callback: (context: BrowserChatContext | null) => void) => {
      const listener = (_event: unknown, context: BrowserChatContext | null) => callback(context);
      ipcRenderer.on(CHANNELS.browser.chatContext, listener);
      return () => { ipcRenderer.removeListener(CHANNELS.browser.chatContext, listener); };
    },
    onAction: (callback: (action: BrowserChatAction) => void) => {
      const listener = (_event: unknown, action: BrowserChatAction) => callback(action);
      ipcRenderer.on(CHANNELS.browser.chatAction, listener);
      return () => { ipcRenderer.removeListener(CHANNELS.browser.chatAction, listener); };
    },
  },
  htmlApps: {
    list: (): Promise<ServiceResponse<InstalledHtmlApp[]>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.list),
    getIcon: (target: HtmlAppIconTarget): Promise<ServiceResponse<string | null>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.getIcon, target),
    onIconsChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(CHANNELS.htmlApps.iconsChanged, listener);
      return () => ipcRenderer.removeListener(CHANNELS.htmlApps.iconsChanged, listener);
    },
    open: (id: string): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.open, id),
    edit: (id: string, provider: HtmlAppEditorId): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.edit, id, provider),
    uninstall: (id: string): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.uninstall, id),
    chooseIcon: (): Promise<ServiceResponse<string | null>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.chooseIcon),
    saveAppearance: (id: string, appearance: HtmlAppAppearance): Promise<ServiceResponse<InstalledHtmlApp>> =>
      ipcRenderer.invoke(CHANNELS.htmlApps.saveAppearance, id, appearance),
  },
  browser: {
    createTab: (url?: string, ownerKey?: string) =>
      ipcRenderer.invoke(CHANNELS.browser.createTab, url, ownerKey),
    createHtmlPreviewTab: (filePath: string, ownerKey?: string) =>
      ipcRenderer.invoke(CHANNELS.browser.createHtmlPreviewTab, filePath, ownerKey),
    createHtmlAppPreviewTab: (app: PreviewHtmlAppPayload, ownerKey: string) =>
      ipcRenderer.invoke(CHANNELS.browser.createHtmlAppPreviewTab, app, ownerKey),
    prepareHtmlAppSetup: (tabId: string): Promise<ServiceResponse<HtmlAppSetupReview>> =>
      ipcRenderer.invoke(CHANNELS.browser.prepareHtmlAppSetup, tabId),
    confirmHtmlAppSetup: (tabId: string, revision: string): Promise<ServiceResponse<null>> =>
      ipcRenderer.invoke(CHANNELS.browser.confirmHtmlAppSetup, tabId, revision),
    setContext: (ownerKey: string, showBlankTab = false) =>
      ipcRenderer.invoke(CHANNELS.browser.setContext, ownerKey, showBlankTab),
    reassignTabs: (fromOwnerKey: string, toOwnerKey: string) =>
      ipcRenderer.invoke(CHANNELS.browser.reassignTabs, fromOwnerKey, toOwnerKey),
    listOwnerKeys: () => ipcRenderer.invoke(CHANNELS.browser.listOwnerKeys),
    forgetContext: (target: { backendId: string; kind: "run" | "workspace"; id: string }) =>
      ipcRenderer.invoke(CHANNELS.browser.forgetContext, target),
    closeTab: (tabId: string) =>
      ipcRenderer.invoke(CHANNELS.browser.closeTab, tabId),
    activateTab: (tabId: string) =>
      ipcRenderer.invoke(CHANNELS.browser.activateTab, tabId),
    attach: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke(CHANNELS.browser.attach, bounds),
    detach: () => ipcRenderer.invoke(CHANNELS.browser.detach),
    destroy: () => ipcRenderer.invoke(CHANNELS.browser.destroy),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke(CHANNELS.browser.setBounds, bounds),
    setSideBounds: (ownerKey: string, tabId: string, bounds: { x: number; y: number; width: number; height: number } | null) =>
      ipcRenderer.invoke(CHANNELS.browser.setSideBounds, ownerKey, tabId, bounds),
    setVisible: (visible: boolean) =>
      ipcRenderer.invoke(CHANNELS.browser.setVisible, visible),
    setSuppressed: (lease: string, suppressed: boolean) =>
      ipcRenderer.invoke(CHANNELS.browser.setSuppressed, lease, suppressed),
    overlayFrameReady: (id: string) => ipcRenderer.invoke(CHANNELS.browser.overlayFrameReady, id),
    onOverlayFrame: (callback: (frame: BrowserOverlayFrame | null) => void) => {
      const listener = (_: unknown, frame: BrowserOverlayFrame | null) => callback(frame);
      ipcRenderer.on(CHANNELS.browser.overlayFrame, listener);
      return () => { ipcRenderer.removeListener(CHANNELS.browser.overlayFrame, listener); };
    },
    navigate: (url: string) => ipcRenderer.invoke(CHANNELS.browser.navigate, url),
    back: () => ipcRenderer.invoke(CHANNELS.browser.back),
    forward: () => ipcRenderer.invoke(CHANNELS.browser.forward),
    reload: () => ipcRenderer.invoke(CHANNELS.browser.reload),
    stop: () => ipcRenderer.invoke(CHANNELS.browser.stop),
    setSelectMode: (enabled: boolean, theme?: BrowserAnnotationTheme) =>
      ipcRenderer.invoke(CHANNELS.browser.setSelectMode, enabled, theme),
    getNavState: () => ipcRenderer.invoke(CHANNELS.browser.getNavState),
    getState: () => ipcRenderer.invoke(CHANNELS.browser.getState),
    getDownloads: () => ipcRenderer.invoke(CHANNELS.browser.getDownloads),
    getHistory: () => ipcRenderer.invoke(CHANNELS.browser.getHistory),
    removeHistoryEntry: (historyEntryId: string) =>
      ipcRenderer.invoke(CHANNELS.browser.removeHistoryEntry, historyEntryId),
    clearBrowsingData: (input: BrowserClearDataOptions) =>
      ipcRenderer.invoke(CHANNELS.browser.clearBrowsingData, input),
    clearHistory: () => ipcRenderer.invoke(CHANNELS.browser.clearHistory),
    cancelDownload: (downloadId: string) =>
      ipcRenderer.invoke(CHANNELS.browser.cancelDownload, downloadId),
    clearDownloads: () => ipcRenderer.invoke(CHANNELS.browser.clearDownloads),
    openDownload: (downloadId: string) =>
      ipcRenderer.invoke(CHANNELS.browser.openDownload, downloadId),
    showDownloadInFolder: (downloadId: string) =>
      ipcRenderer.invoke(CHANNELS.browser.showDownloadInFolder, downloadId),
    setZoomFactor: (factor: number) =>
      ipcRenderer.invoke(CHANNELS.browser.setZoomFactor, factor),
    setDeviceEmulation: (input: BrowserDeviceEmulation) =>
      ipcRenderer.invoke(CHANNELS.browser.setDeviceEmulation, input),
    findInPage: (input: {
      query: string;
      forward?: boolean;
      findNext?: boolean;
    }) => ipcRenderer.invoke(CHANNELS.browser.findInPage, input),
    stopFindInPage: (
      action: "clearSelection" | "keepSelection" = "clearSelection",
    ) => ipcRenderer.invoke(CHANNELS.browser.stopFindInPage, action),
    printPage: () => ipcRenderer.invoke(CHANNELS.browser.printPage),
    captureScreenshot: (mode: "viewport" | "fullPage") =>
      ipcRenderer.invoke(CHANNELS.browser.captureScreenshot, mode),
    /** Remove a browser capture PNG from userData/browser-captures. Pass the basename only. */
    deleteCapture: (captureName: string) =>
      ipcRenderer.invoke(CHANNELS.browser.deleteCapture, captureName),
    onNavState: (
      callback: (state: {
        tabId: string;
        url: string;
        title: string;
        faviconUrl: string | null;
        canGoBack: boolean;
        canGoForward: boolean;
        isLoading: boolean;
        zoomFactor: number;
        deviceEmulation: BrowserDeviceEmulation;
      }) => void,
    ) => {
      const listener = (_: any, state: any) => callback(state);
      ipcRenderer.on(CHANNELS.browser.navState, listener);
      return () => ipcRenderer.removeListener(CHANNELS.browser.navState, listener);
    },
    onStateChanged: (
      callback: (state: {
        ownerKey: string;
        activeTabId: string;
        tabs: Array<{
          tabId: string;
          url: string;
          title: string;
          faviconUrl: string | null;
          canGoBack: boolean;
          canGoForward: boolean;
          isLoading: boolean;
          isCrashed: boolean;
          zoomFactor: number;
          deviceEmulation: BrowserDeviceEmulation;
        }>;
      }) => void,
    ) => {
      const listener = (_: any, state: any) => callback(state);
      ipcRenderer.on(CHANNELS.browser.stateChanged, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.browser.stateChanged, listener);
    },
    onFindResult: (
      callback: (result: {
        tabId: string;
        activeMatchOrdinal: number;
        matches: number;
        finalUpdate: boolean;
      }) => void,
    ) => {
      const listener = (_: any, result: any) => callback(result);
      ipcRenderer.on(CHANNELS.browser.findResult, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.browser.findResult, listener);
    },
    onShortcut: (
      callback: (data:
        | { action: "focus-location" | "find" }
        | { action: "app-shortcut"; shortcutId: KeyboardShortcutId }
      ) => void,
    ) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.browser.shortcut, listener);
      return () => {
        ipcRenderer.removeListener(CHANNELS.browser.shortcut, listener);
      };
    },
    onDownloadsChanged: (
      callback: (downloads: BrowserDownload[]) => void,
    ) => {
      const listener = (_: any, downloads: BrowserDownload[]) =>
        callback(downloads);
      ipcRenderer.on(CHANNELS.browser.downloadsChanged, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.browser.downloadsChanged, listener);
    },
    onHistoryChanged: (
      callback: (entries: BrowserHistoryEntry[]) => void,
    ) => {
      const listener = (_: any, entries: BrowserHistoryEntry[]) =>
        callback(entries);
      ipcRenderer.on(CHANNELS.browser.historyChanged, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.browser.historyChanged, listener);
    },
    onSelectModeChanged: (callback: (data: { enabled: boolean }) => void) => {
      const listener = (_: any, data: any) => callback(data);
      ipcRenderer.on(CHANNELS.browser.selectModeChanged, listener);
      return () =>
        ipcRenderer.removeListener(CHANNELS.browser.selectModeChanged, listener);
    },
    onSelection: (callback: (selection: any) => void) => {
      const listener = (_: any, selection: any) => callback(selection);
      ipcRenderer.on(CHANNELS.browser.selection, listener);
      return () => ipcRenderer.removeListener(CHANNELS.browser.selection, listener);
    },
  },

  // Automation operations (scheduled jobs)
  automations: {
    getAll: () => ipcRenderer.invoke(CHANNELS.automations.getAll),
    getById: (id: string) => ipcRenderer.invoke(CHANNELS.automations.getById, id),
    create: (accountId: string, input: unknown) =>
      ipcRenderer.invoke(CHANNELS.automations.create, accountId, input),
    update: (id: string, input: unknown) =>
      ipcRenderer.invoke(CHANNELS.automations.update, id, input),
    delete: (id: string) => ipcRenderer.invoke(CHANNELS.automations.delete, id),
    execute: (id: string) => ipcRenderer.invoke(CHANNELS.automations.execute, id),
    getRunHistory: (automationId: string, limit?: number) =>
      ipcRenderer.invoke(CHANNELS.automations.getRunHistory, automationId, limit),
    getAvailableActions: () => ipcRenderer.invoke(CHANNELS.automations.getAvailableActions),
  },

  // Pull request inbox (live provider queries, GitHub for now)
  pullRequests: {
    getAvailability: (provider?: string) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.getAvailability, provider),
    search: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.search, input),
    getDetail: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.getDetail, input),
    getCommits: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.getCommits, input),
    getActivity: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.getActivity, input),
    getDiff: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.getDiff, input),
    getWatch: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.getWatch, input),
    setWatch: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.setWatch, input),
    merge: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.merge, input),
    markReady: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.markReady, input),
    addComment: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.addComment, input),
    addReviewComment: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.addReviewComment, input),
    submitReview: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.submitReview, input),
    replyToThread: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.replyToThread, input),
    resolveThread: (input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pullRequests.resolveThread, input),
  },
  playbooks: {
    uploadFile: (file: PlaybookUpload): Promise<ServiceResponse<PlaybookFile>> => ipcRenderer.invoke(CHANNELS.playbooks.uploadFile, file),
    readFile: (fileId: string, thumbnail?: boolean): Promise<ServiceResponse<{ mimeType: string; data: string }>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.readFile, fileId, thumbnail),
    webhookSettings: (target: PlaybookWebhook): Promise<ServiceResponse<import("@mains/contracts/pulse-webhooks").PulseWebhookSettings>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.webhookSettings, target),
    configureWebhook: (target: PlaybookWebhook, enabled: boolean): Promise<ServiceResponse<import("@mains/contracts/pulse-webhooks").PulseWebhookSettings>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.configureWebhook, target, enabled),
    githubWebhook: (target: PlaybookWebhook, request: GitHubWebhookRequest): Promise<ServiceResponse<GitHubWebhookSettings>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.githubWebhook, target, request),
    sendWebhookTest: (target: PlaybookWebhook): Promise<ServiceResponse<import("@mains/contracts/pulse-webhooks").PulseWebhookTestResult>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.sendWebhookTest, target),
    getAll: (options?: PlaybookListOptions): Promise<ServiceResponse<PlaybookSummary[]>> => ipcRenderer.invoke(CHANNELS.playbooks.getAll, options),
    getById: (id: string): Promise<ServiceResponse<Playbook | null>> => ipcRenderer.invoke(CHANNELS.playbooks.getById, id),
    create: (input: PlaybookDraft): Promise<ServiceResponse<Playbook>> => ipcRenderer.invoke(CHANNELS.playbooks.create, input),
    update: (input: SavePlaybook, undoFileIds?: string[]): Promise<ServiceResponse<Playbook>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.update, input, undoFileIds),
    releaseUndoFiles: (input: PlaybookIdentity): Promise<ServiceResponse<void>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.releaseUndoFiles, input),
    delete: (input: PlaybookIdentity): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.playbooks.delete, input),
    setSchedule: (input: PlaybookIdentity & { enabled: boolean }): Promise<ServiceResponse<Playbook>> =>
      ipcRenderer.invoke(CHANNELS.playbooks.setSchedule, input),
    runNow: (input: StartPlaybook): Promise<ServiceResponse<PlaybookRunSummary>> => ipcRenderer.invoke(CHANNELS.playbooks.runNow, input),
    getRun: (id: string): Promise<ServiceResponse<PlaybookRun | null>> => ipcRenderer.invoke(CHANNELS.playbooks.getRun, id),
    decide: (input: PlaybookDecision & { approved: boolean }): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.playbooks.decide, input),
    retry: (input: PlaybookDecision): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.playbooks.retry, input),
    cancel: (id: string): Promise<ServiceResponse<void>> => ipcRenderer.invoke(CHANNELS.playbooks.cancel, id),
  },
  // Pulse operations (scheduled work runs)
  pulse: {
    webhookSettings: (id: string): Promise<ServiceResponse<import("@mains/contracts/pulse-webhooks").PulseWebhookSettings>> =>
      ipcRenderer.invoke(CHANNELS.pulse.webhookSettings, id),
    configureWebhook: (id: string, enabled: boolean): Promise<ServiceResponse<import("@mains/contracts/pulse-webhooks").PulseWebhookSettings>> =>
      ipcRenderer.invoke(CHANNELS.pulse.configureWebhook, id, enabled),
    githubWebhook: (id: string, request: GitHubWebhookRequest): Promise<ServiceResponse<GitHubWebhookSettings>> =>
      ipcRenderer.invoke(CHANNELS.pulse.githubWebhook, id, request),
    sendWebhookTest: (id: string): Promise<ServiceResponse<import("@mains/contracts/pulse-webhooks").PulseWebhookTestResult>> =>
      ipcRenderer.invoke(CHANNELS.pulse.sendWebhookTest, id),
    getAll: () => ipcRenderer.invoke(CHANNELS.pulse.getAll),
    getById: (id: string) => ipcRenderer.invoke(CHANNELS.pulse.getById, id),
    create: (accountId: string, input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pulse.create, accountId, input),
    createRoutine: (accountId: string, assistantId: string, input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pulse.createRoutine, accountId, assistantId, input),
    update: (id: string, input: unknown) =>
      ipcRenderer.invoke(CHANNELS.pulse.update, id, input),
    delete: (id: string) => ipcRenderer.invoke(CHANNELS.pulse.delete, id),
    toggle: (id: string, isActive: boolean) =>
      ipcRenderer.invoke(CHANNELS.pulse.toggle, id, isActive),
    runNow: (id: string) => ipcRenderer.invoke(CHANNELS.pulse.runNow, id),
  },
};

// Expose protected methods that allow the renderer process
// to use ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld("api", api);

// Generic, channel-based transport bridge. The renderer's Transport abstraction
// (src/renderer/lib/transport) routes every request/response (`invoke`) and push
// subscription (`subscribe`) through this, so the same call sites can later be
// pointed at a remote backend over WebSocket instead of Electron IPC by swapping
// the active transport. This is purely additive — the namespaced `window.api`
// above is unchanged. See docs/design/remote-backend.md.
const mainTransport = {
  invoke: (channel: string, args: unknown[] = []) =>
    ipcRenderer.invoke(channel, ...args),
  subscribe: (channel: string, listener: (payload: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, handler as never);
    return () => ipcRenderer.removeListener(channel, handler as never);
  },
};

contextBridge.exposeInMainWorld("mainTransport", mainTransport);

export type ApiType = typeof api;
export type MainTransport = typeof mainTransport;
