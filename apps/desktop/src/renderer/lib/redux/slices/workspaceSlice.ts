import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { ChatWorktreeSource } from "@mains/contracts/workspace-intake";
import { acknowledgeProviderLogin, closeProviderLogin, openProviderLogin, type ProviderAuthTerminalState } from "@/features/workspace/lib/provider-auth-terminal";
export type { ProviderAuthTerminalState } from "@/features/workspace/lib/provider-auth-terminal";
import type { FileNode, FileContentResponse } from "@/features/workspace/types/file-explorer";
import type { IssueWithEntity } from "@/lib/redux/api/entitiesApi";
import {
  contextItemKey,
  isSameContextItem,
  type ContextItem,
  type ContextKind,
} from "@/features/workspace/lib/composer-context";
import { isRunTab } from "@/features/workspace/lib/repo-utils";
import { PROVIDER_IDS } from "../../../../shared/provider-ids";
import { snapshotRunSettingConfig, type ConversationSettings } from "@mains/contracts/run-settings";
import { transferRightPaneContext } from "../pane-actions";
import {
  isWorkspaceDraftOwnerKey,
  isWorkspaceChatDraftOwnerKey,
  isWorkspaceViewKey,
  runOwnerKey,
  providerSettingsKey,
  viewKeyBelongsToBackend,
  workspaceReviewKey,
  type StoredReviewSource,
} from "../../../../shared/ui-state-keys";


/** The model actually submitted, independent of the chat currently on screen. */
export interface SentMessageModel {
  spaceId: string;
  providerId: string;
  model: string;
  effort: Pick<ConversationSettings["config"], "effortLevel" | "modelReasoningEffort" | "thinkingMode" | "ultracode">;
}

export interface EditorRevealTarget {
  fullPath: string;
  /** One-based line number. */
  line: number;
  /** Zero-based UTF-16 offsets within the line, end exclusive. */
  start: number;
  end: number;
}

interface WorkspaceViewSnapshot {
  selectedFile: FileNode | null;
  editorMinimized?: boolean;
  explorerExpandedPaths: string[];
  activeTab: string;
  openRunIds?: string[];
  previousNonEditorTab: string | null;
  openIssueTabs: IssueWithEntity[];
  reviewTabOpen?: boolean;
  reviewMinimized?: boolean;
  reviewRunId?: string | null;
}

export interface ReviewFileState {
  patchId: string;
  reviewed: boolean;
  collapsed: boolean;
}

export interface WorkspaceState {
  activeWorkspaceId: string | null;
  /** The currently loaded local UI snapshot, distinct from the domain workspace. */
  workspaceViewKey: string | null;
  workspaceViews: Record<string, WorkspaceViewSnapshot>;
  /** A split draft keeps the same composer owner when it becomes the workspace's main chat. */
  primaryChatDraftByView: Record<string, { id: string; spaceId: string }>;
  /** Review progress and accordion choices for each file's current patch. */
  reviewFileStatesByWorkspace: Record<string, Record<string, ReviewFileState>>;
  /** A new workspace may land on its newest run; restored views keep their tab. */
  workspaceViewNeedsDefaultRun: boolean;
  activeWorkspaceIdByProvider: Record<string, string>;
  selectedModelByProvider: Record<string, string>;
  /** Last catalogue label for a selected model, scoped to its backend and provider. */
  modelDisplayNameByKey: Record<string, string>;
  conversationSettingsByKey: Record<string, ConversationSettings>;
  pendingRunHandoffs: Record<string, true>;
  lastRunSettingsByProvider: Record<string, ConversationSettings>;
  /** Most recent first, at most one accepted send per provider. */
  recentSentModelsByBackend: Record<string, SentMessageModel[]>;
  lastSentOrderByProvider: Record<string, number>;
  /** In-flight settings intent is renderer-local and is never persisted. */
  runSettingsIntentByProvider: Record<string, { revision: number; ownerKey: string }>;
  lastRunSettingsRevisionByProvider: Record<string, number>;
  selectedProviderId: string;
  /** Mounted run only. Opening an existing chat must leave new-chat preferences alone. */
  composerRunSpace: { backendId: string | null; spaceId: string | null; providerId: string; mode: string } | null;
  lastWorkspaceByBackend: Record<string, string>;
  thinkingEnabled: boolean;
  selectedFile: FileNode | null;
  editorMinimized: boolean;
  selectedFileContent: FileContentResponse | null;
  isLoadingFileContent: boolean;
  fileContentError: string | null;
  /**
   * A span of the selected file to select and scroll to — a content-search
   * hit. The code viewer clears it once applied; selecting another file
   * drops it.
   */
  editorRevealTarget: EditorRevealTarget | null;
  /**
   * Expanded directory paths in the Files tree. Lives here (not in the
   * component) so the tree survives tab switches and panel toggles, which
   * unmount the explorer.
   */
  explorerExpandedPaths: string[];
  activeTab: "editor" | string;
  /** Explicitly opened chats, independent of the workspace's conversation history. */
  openRunIds: string[];
  /** Tab that was active before "editor" was opened — used to restore on editor close. */
  previousNonEditorTab: string | null;
  /**
   * What the next message carries besides its text — files, issues,
   * skills, and browser/code selections in one insertion-ordered list. See
   * `features/workspace/lib/composer-context.ts` for the union and its identity
   * rules; read it through `useComposerContext()`.
   */
  contextItems: ContextItem[];
  composerContextKey: string;
  composerContextReady: boolean;
  contextItemsByKey: Record<string, ContextItem[]>;
  draftTextByKey: Record<string, string>;
  /** Session-only. A worktree is acquired when this draft is first sent. */
  chatWorktreeByDraft: Record<string, ChatWorktreeSource>;
  /** A saved empty list overrides directories from the last turn. */
  runDirectoryDrafts: Record<string, string[]>;
  /** The conversation opened from each plugin page, scoped to backend/space/app. */
  mcpAppRunIdByKey: Record<string, string>;
  openIssueTabs: IssueWithEntity[];
  reviewTabOpen: boolean;
  reviewMinimized: boolean;
  reviewRunId: string | null;
  /**
   * Purpose-scoped provider login terminal. Unlike the general workspace
   * terminal this may be shown in every mode, but only after an explicit
   * Sign in action. It is intentionally not part of persisted renderer state.
   */
  providerAuthTerminal: ProviderAuthTerminalState | null;
  pendingReviewTarget: {
    type: "uncommittedChanges" | "baseBranch" | "commit" | "custom";
    branch?: string;
    sha?: string;
    title?: string;
    instructions?: string;
  } | null;
  /**
   * The run tab to select once the workspace page mounts, instead of the newest
   * one. Set when the user jumps to a specific run from outside the page — the
   * background-runs dock — and consumed once by the run hook.
   */
  pendingRunId: string | null;
  /** One-time welcome animation for a freshly opened installed-app edit. */
  pendingAppEditWelcomeRunId: string | null;
  /** Work/Chat: Collection assigned to the next new run; null is standalone. */
  selectedCollectionId: string | null;
}

const initialState: WorkspaceState = {
  activeWorkspaceId: null,
  workspaceViewKey: null,
  workspaceViews: {},
  primaryChatDraftByView: {},
  reviewFileStatesByWorkspace: {},
  workspaceViewNeedsDefaultRun: false,
  activeWorkspaceIdByProvider: {},
  selectedModelByProvider: {},
  modelDisplayNameByKey: {},
  conversationSettingsByKey: {},
  pendingRunHandoffs: {},
  lastRunSettingsByProvider: {},
  recentSentModelsByBackend: {},
  lastSentOrderByProvider: {},
  runSettingsIntentByProvider: {},
  lastRunSettingsRevisionByProvider: {},
  selectedProviderId: PROVIDER_IDS.claude,
  composerRunSpace: null,
  lastWorkspaceByBackend: {},
  thinkingEnabled: false,
  selectedFile: null,
  editorMinimized: false,
  selectedFileContent: null,
  isLoadingFileContent: false,
  fileContentError: null,
  editorRevealTarget: null,
  explorerExpandedPaths: [],
  activeTab: "editor",
  openRunIds: [],
  previousNonEditorTab: null,
  contextItems: [],
  composerContextKey: "default",
  composerContextReady: false,
  contextItemsByKey: {},
  draftTextByKey: {},
  chatWorktreeByDraft: {},
  runDirectoryDrafts: {},
  mcpAppRunIdByKey: {},
  openIssueTabs: [],
  reviewTabOpen: false,
  reviewMinimized: false,
  reviewRunId: null,
  providerAuthTerminal: null,
  pendingReviewTarget: null,
  pendingRunId: null,
  pendingAppEditWelcomeRunId: null,
  selectedCollectionId: null,
};

function snapshotWorkspaceView(state: WorkspaceState): WorkspaceViewSnapshot {
  return {
    selectedFile: state.selectedFile?.extension === "diff" ? null : state.selectedFile,
    editorMinimized: state.editorMinimized || undefined,
    explorerExpandedPaths: state.explorerExpandedPaths,
    activeTab: state.activeTab,
    openRunIds: state.openRunIds,
    previousNonEditorTab: state.previousNonEditorTab,
    openIssueTabs: state.openIssueTabs,
    reviewTabOpen: state.reviewTabOpen,
    reviewMinimized: state.reviewMinimized || undefined,
    reviewRunId: state.reviewRunId,
  };
}

function restoreWorkspaceView(state: WorkspaceState, view?: WorkspaceViewSnapshot): void {
  state.selectedFile = view?.selectedFile ?? null;
  state.editorMinimized = view?.editorMinimized ?? false;
  state.selectedFileContent = null;
  state.fileContentError = null;
  state.isLoadingFileContent = false;
  state.editorRevealTarget = null;
  state.explorerExpandedPaths = view?.explorerExpandedPaths ?? [];
  state.activeTab = view?.activeTab ?? "editor";
  state.openRunIds = view?.openRunIds ?? (view && isRunTab(view.activeTab) ? [view.activeTab] : []);
  state.previousNonEditorTab = view?.previousNonEditorTab ?? null;
  state.openIssueTabs = view?.openIssueTabs ?? [];
  state.reviewTabOpen = view?.reviewTabOpen ?? false;
  state.reviewMinimized = view?.reviewMinimized ?? false;
  state.reviewRunId = view?.reviewRunId ?? null;
}

function activateComposerContext(state: WorkspaceState, key: string) {
  state.composerContextReady = true;
  if (state.composerContextKey === key) return;
  // Appshots are captured outside a chat and follow the next message,
  // even if the user navigates before sending it.
  const appshots = state.contextItems.filter((item) => item.kind === "appshot");
  state.contextItemsByKey[state.composerContextKey] = state.contextItems
    .filter((item) => item.kind !== "appshot");
  state.composerContextKey = key;
  const owned = state.contextItemsByKey[key] ?? [];
  state.contextItems = [...owned];
  for (const appshot of appshots) {
    if (!state.contextItems.some((item) => isSameContextItem(item, appshot))) {
      state.contextItems.push(appshot);
    }
  }
  state.contextItemsByKey[key] = state.contextItems;
}

function saveReviewFileState(state: WorkspaceState, key: string, path: string, file: ReviewFileState): void {
  if (file.reviewed || file.collapsed) {
    // A computed own property also supports files named __proto__.
    state.reviewFileStatesByWorkspace[key] = { ...state.reviewFileStatesByWorkspace[key], [path]: file };
  } else {
    const files = state.reviewFileStatesByWorkspace[key];
    if (!files) return;
    delete files[path];
    if (!Object.keys(files).length) delete state.reviewFileStatesByWorkspace[key];
  }
}

function detachRunFromViews(state: WorkspaceState, backendId: string, runId: string): void {
  for (const [key, id] of Object.entries(state.mcpAppRunIdByKey)) {
    if (id === runId && viewKeyBelongsToBackend(key, backendId)) delete state.mcpAppRunIdByKey[key];
  }
  for (const [key, view] of Object.entries(state.workspaceViews)) {
    if (!viewKeyBelongsToBackend(key, backendId)) continue;
    view.openRunIds = view.openRunIds?.filter((id) => id !== runId);
    if (view.activeTab === runId) view.activeTab = "editor";
    if (view.reviewRunId === runId) view.reviewRunId = null;
    if (view.previousNonEditorTab === runId) view.previousNonEditorTab = null;
  }
  if (state.workspaceViewKey && viewKeyBelongsToBackend(state.workspaceViewKey, backendId)) {
    state.openRunIds = state.openRunIds.filter((id) => id !== runId);
    if (state.activeTab === runId) {
      state.activeTab = "editor";
      // A stale list may still contain this run until its query refreshes.
      state.workspaceViewNeedsDefaultRun = false;
    }
    if (state.reviewRunId === runId) state.reviewRunId = null;
    if (state.previousNonEditorTab === runId) state.previousNonEditorTab = null;
  }
  if (state.pendingRunId === runId) state.pendingRunId = null;
}

const workspaceSlice = createSlice({
  name: "workspace",
  initialState,
  reducers: {
    setRunHandoffPending: (state, { payload }: PayloadAction<{ key: string; pending: boolean }>) => {
      if (payload.pending) state.pendingRunHandoffs[payload.key] = true;
      else delete state.pendingRunHandoffs[payload.key];
    },
    setComposerRunSpace: (state, { payload }: PayloadAction<WorkspaceState["composerRunSpace"]>) => {
      state.composerRunSpace = payload;
    },
    activateWorkspaceView: (
      state,
      action: PayloadAction<{ key: string; workspaceId: string | null; providerId: string; backendId?: string | null; rememberWorkspace?: boolean }>,
    ) => {
      const { key, workspaceId, providerId, rememberWorkspace = true } = action.payload;
      if (state.workspaceViewKey !== key) {
        if (state.workspaceViewKey) {
          state.workspaceViews[state.workspaceViewKey] = snapshotWorkspaceView(state);
        }
        const savedView = state.workspaceViews[key];
        restoreWorkspaceView(state, savedView);
        state.workspaceViewNeedsDefaultRun = !savedView;
        state.workspaceViewKey = key;
      }
      if (state.selectedProviderId !== providerId) state.providerAuthTerminal = null;
      state.activeWorkspaceId = workspaceId;
      state.selectedProviderId = providerId;
      if (workspaceId && rememberWorkspace) {
        state.lastWorkspaceByBackend[action.payload.backendId ?? "local"] = workspaceId;
        state.activeWorkspaceIdByProvider[providerId] = workspaceId;
      }
    },
    setComposerContextKey: (state, action: PayloadAction<string>) => {
      activateComposerContext(state, action.payload);
    },
    setPrimaryChatDraft: (state, { payload }: PayloadAction<{ viewKey: string; id: string; spaceId: string }>) => {
      const { viewKey, id, spaceId } = payload;
      state.primaryChatDraftByView[viewKey] = { id, spaceId };
    },
    setDraftText: (state, action: PayloadAction<{ key: string; text: string }>) => {
      if (action.payload.text) state.draftTextByKey[action.payload.key] = action.payload.text;
      else delete state.draftTextByKey[action.payload.key];
    },
    setChatWorktree: (state, { payload }: PayloadAction<{ key: string; source: ChatWorktreeSource | null }>) => {
      if (payload.source) state.chatWorktreeByDraft[payload.key] = payload.source;
      else delete state.chatWorktreeByDraft[payload.key];
    },
    setRunDirectoryDraft: (state, { payload }: PayloadAction<{ key: string; directories: string[] }>) => {
      state.runDirectoryDrafts[payload.key] = payload.directories;
    },
    clearRunDirectoryDraft: (state, { payload }: PayloadAction<string>) => {
      delete state.runDirectoryDrafts[payload];
    },
    setMcpAppRunId: (state, action: PayloadAction<{ key: string; runId: string | null }>) => {
      if (action.payload.runId) state.mcpAppRunIdByKey[action.payload.key] = action.payload.runId;
      else delete state.mcpAppRunIdByKey[action.payload.key];
    },
    detachArchivedRun: (state, action: PayloadAction<{ backendId: string; runId: string }>) => {
      detachRunFromViews(state, action.payload.backendId, action.payload.runId);
    },
    detachAssistantRun: (state, action: PayloadAction<{ backendId: string; runId: string }>) => {
      detachRunFromViews(state, action.payload.backendId, action.payload.runId);
    },
    forgetRunUiState: (state, action: PayloadAction<{ backendId: string; runId: string }>) => {
      const { backendId, runId } = action.payload;
      const ownerKey = runOwnerKey(backendId, runId);
      delete state.draftTextByKey[ownerKey];
      delete state.runDirectoryDrafts[ownerKey];
      delete state.contextItemsByKey[ownerKey];
      delete state.conversationSettingsByKey[ownerKey];
      if (state.composerContextKey === ownerKey) {
        state.contextItems = [];
        state.composerContextKey = "default";
        state.composerContextReady = false;
      }

      detachRunFromViews(state, backendId, runId);
    },
    forgetWorkspaceChatDraft: (state, { payload }: PayloadAction<{ backendId: string; workspaceId: string; draftId: string }>) => {
      const { backendId, workspaceId, draftId } = payload;
      for (const [key, draft] of Object.entries(state.primaryChatDraftByView)) {
        if (draft.id === draftId && isWorkspaceViewKey(key, backendId, workspaceId)) delete state.primaryChatDraftByView[key];
      }
      for (const drafts of [state.draftTextByKey, state.contextItemsByKey, state.conversationSettingsByKey, state.runDirectoryDrafts, state.chatWorktreeByDraft]) {
        for (const key of Object.keys(drafts)) {
          if (isWorkspaceChatDraftOwnerKey(key, backendId, workspaceId, draftId)) delete drafts[key];
        }
      }
    },
    forgetWorkspaceUiState: (state, action: PayloadAction<{ backendId: string; workspaceId: string }>) => {
      const { backendId, workspaceId } = action.payload;
      delete state.reviewFileStatesByWorkspace[workspaceReviewKey(backendId, workspaceId)];
      delete state.reviewFileStatesByWorkspace[workspaceReviewKey(backendId, workspaceId, "branch")];
      if (state.lastWorkspaceByBackend[backendId] === workspaceId) delete state.lastWorkspaceByBackend[backendId];
      for (const key of Object.keys(state.workspaceViews)) {
        if (isWorkspaceViewKey(key, backendId, workspaceId)) delete state.workspaceViews[key];
      }
      for (const key of Object.keys(state.primaryChatDraftByView)) {
        if (isWorkspaceViewKey(key, backendId, workspaceId)) delete state.primaryChatDraftByView[key];
      }
      for (const key of Object.keys(state.runDirectoryDrafts)) {
        if (isWorkspaceDraftOwnerKey(key, backendId, workspaceId)) delete state.runDirectoryDrafts[key];
      }
      for (const key of Object.keys(state.chatWorktreeByDraft)) {
        if (isWorkspaceDraftOwnerKey(key, backendId, workspaceId)) delete state.chatWorktreeByDraft[key];
      }
      for (const key of Object.keys(state.draftTextByKey)) {
        if (isWorkspaceDraftOwnerKey(key, backendId, workspaceId)) delete state.draftTextByKey[key];
      }
      for (const key of Object.keys(state.contextItemsByKey)) {
        if (isWorkspaceDraftOwnerKey(key, backendId, workspaceId)) delete state.contextItemsByKey[key];
      }
      for (const key of Object.keys(state.conversationSettingsByKey)) {
        if (isWorkspaceDraftOwnerKey(key, backendId, workspaceId)) delete state.conversationSettingsByKey[key];
      }
      if (isWorkspaceDraftOwnerKey(state.composerContextKey, backendId, workspaceId)) {
        state.contextItems = [];
        state.composerContextKey = "default";
        state.composerContextReady = false;
      }
      if (state.workspaceViewKey && isWorkspaceViewKey(state.workspaceViewKey, backendId, workspaceId)) {
        state.workspaceViewKey = null;
        state.workspaceViewNeedsDefaultRun = false;
        state.activeWorkspaceId = null;
        restoreWorkspaceView(state);
      }
      for (const [providerId, selectedId] of Object.entries(state.activeWorkspaceIdByProvider)) {
        if (selectedId === workspaceId) delete state.activeWorkspaceIdByProvider[providerId];
      }
    },
    setWorkspaceModel: (state, action: PayloadAction<{ providerId: string; model: string }>) => {
      state.selectedModelByProvider[action.payload.providerId] = action.payload.model;
    },
    rememberModelDisplayName: (state, { payload }: PayloadAction<{ key: string; name: string }>) => {
      state.modelDisplayNameByKey[payload.key] = payload.name;
    },
    setConversationSettings: (state, action: PayloadAction<{ key: string; settings: ConversationSettings }>) => {
      state.conversationSettingsByKey[action.payload.key] = action.payload.settings;
    },
    beginRunSettingsIntent: (state, action: PayloadAction<{ backendId: string | null; providerId: string; ownerKey: string }>) => {
      const { backendId, providerId, ownerKey } = action.payload;
      const key = providerSettingsKey(backendId, providerId);
      state.runSettingsIntentByProvider[key] = { revision: (state.runSettingsIntentByProvider[key]?.revision ?? 0) + 1, ownerKey };
    },
    rememberSentModel: (state, { payload }: PayloadAction<{
      backendId: string | null; providerId: string; spaceId: string; settings: ConversationSettings; order: number;
    }>) => {
      const { providerId, spaceId, settings, order } = payload;
      const backend = payload.backendId ?? "local";
      // Keep late acknowledgements from other providers as fallbacks, in
      // submission order. Restored entries precede all sends in this session.
      const key = providerSettingsKey(payload.backendId, providerId);
      const orders = state.lastSentOrderByProvider;
      if (order < (orders[key] ?? 0)) return;
      orders[key] = order;
      const { effortLevel, modelReasoningEffort, thinkingMode, ultracode } = snapshotRunSettingConfig(providerId, { ...settings.config });
      const recent = (state.recentSentModelsByBackend[backend] ?? []).filter((item) => item.providerId !== providerId);
      const index = recent.findIndex((item) => (orders[providerSettingsKey(payload.backendId, item.providerId)] ?? 0) <= order);
      recent.splice(index < 0 ? recent.length : index, 0, {
        spaceId, providerId, model: settings.model, effort: { effortLevel, modelReasoningEffort, thinkingMode, ultracode },
      });
      state.recentSentModelsByBackend[backend] = recent;
    },
    rememberRunSettings: (state, action: PayloadAction<{ backendId: string | null; providerId: string; settings: ConversationSettings; revision?: number }>) => {
      const { backendId, providerId, settings } = action.payload;
      const key = providerSettingsKey(backendId, providerId);
      const revision = action.payload.revision ?? state.runSettingsIntentByProvider[key]?.revision ?? 0;
      // Order by the request/selection, not by response arrival. A newer
      // pending or rejected start must not discard a successful fallback.
      if (revision < (state.lastRunSettingsRevisionByProvider[key] ?? 0)) return;
      state.lastRunSettingsRevisionByProvider[key] = revision;
      state.lastRunSettingsByProvider[key] = {
        model: settings.model,
        config: { ...snapshotRunSettingConfig(providerId, { ...settings.config }), goalMode: false, planMode: false },
      };
    },
    transferConversationSettings: (state, action: PayloadAction<{ fromKey: string; toKey: string }>) => {
      if (action.payload.fromKey === action.payload.toKey) return;
      const settings = state.conversationSettingsByKey[action.payload.fromKey];
      if (settings) state.conversationSettingsByKey[action.payload.toKey] = settings;
      delete state.conversationSettingsByKey[action.payload.fromKey];
    },
    setWorkspaceThinkingEnabled: (state, action: PayloadAction<boolean>) => {
      state.thinkingEnabled = action.payload;
    },
    setSelectedFile: (state, action: PayloadAction<FileNode | null>) => {
      state.selectedFile = action.payload;
      if (action.payload) {
        state.selectedFileContent = null;
        state.fileContentError = null;
      }
      if (state.editorRevealTarget?.fullPath !== action.payload?.fullPath) {
        state.editorRevealTarget = null;
      }
    },
    setEditorMinimized: (state, action: PayloadAction<boolean>) => {
      state.editorMinimized = action.payload;
    },
    revealInEditor: (state, action: PayloadAction<EditorRevealTarget>) => {
      state.editorRevealTarget = action.payload;
    },
    clearEditorReveal: (state) => {
      state.editorRevealTarget = null;
    },
    setSelectedFileContent: (state, action: PayloadAction<FileContentResponse | null>) => {
      state.selectedFileContent = action.payload;
      state.isLoadingFileContent = false;
    },
    setFileContentLoading: (state, action: PayloadAction<boolean>) => {
      state.isLoadingFileContent = action.payload;
    },
    setFileContentError: (state, action: PayloadAction<string | null>) => {
      state.fileContentError = action.payload;
      state.isLoadingFileContent = false;
    },
    clearSelectedFile: (state) => {
      state.selectedFile = null;
      state.editorMinimized = false;
      state.selectedFileContent = null;
      state.fileContentError = null;
      state.isLoadingFileContent = false;
      state.editorRevealTarget = null;
    },
    toggleExplorerPath: (state, action: PayloadAction<string>) => {
      const idx = state.explorerExpandedPaths.indexOf(action.payload);
      if (idx === -1) state.explorerExpandedPaths.push(action.payload);
      else state.explorerExpandedPaths.splice(idx, 1);
    },
    // Union merge — used to reveal a selected file by expanding its ancestors.
    expandExplorerPaths: (state, action: PayloadAction<string[]>) => {
      for (const path of action.payload) {
        if (!state.explorerExpandedPaths.includes(path)) {
          state.explorerExpandedPaths.push(path);
        }
      }
    },
    collapseAllExplorerPaths: (state) => {
      state.explorerExpandedPaths = [];
    },
    setActiveTab: (state, action: PayloadAction<"editor" | string>) => {
      state.workspaceViewNeedsDefaultRun = false;
      // Remember which tab the user was on before opening the editor so we can
      // return there when the editor tab is closed (rather than jumping to runs[0]).
      if (action.payload === "editor" && state.activeTab !== "editor") {
        state.previousNonEditorTab = state.activeTab;
      }
      state.activeTab = action.payload;
      if (isRunTab(action.payload) && !state.openRunIds.includes(action.payload)) {
        state.openRunIds.push(action.payload);
      }
    },
    closeRunTab: (state, action: PayloadAction<string>) => {
      state.openRunIds = state.openRunIds.filter((id) => id !== action.payload);
      if (state.previousNonEditorTab === action.payload) state.previousNonEditorTab = null;
    },
    openReviewTab: (state, action: PayloadAction<{ inPane: true } | undefined>) => {
      if (!state.reviewTabOpen) {
        const target = isRunTab(state.activeTab) ? state.activeTab : state.previousNonEditorTab;
        state.reviewRunId = target && isRunTab(target) ? target : null;
      }
      state.reviewTabOpen = true;
      state.reviewMinimized = false;
      if (!action.payload?.inPane) {
        state.workspaceViewNeedsDefaultRun = false;
        state.activeTab = "review";
      }
    },
    setReviewMinimized: (state, action: PayloadAction<boolean>) => {
      state.reviewMinimized = action.payload;
    },
    closeReviewTab: (state) => {
      state.reviewTabOpen = false;
      state.reviewMinimized = false;
      if (state.activeTab === "review") state.activeTab = "editor";
    },
    setReviewRunId: (state, action: PayloadAction<string | null>) => {
      state.reviewRunId = action.payload;
    },
    setReviewFileReviewed: (state, action: PayloadAction<{
      backendId: string | null; workspaceId: string; source?: StoredReviewSource; path: string; patchId: string; reviewed: boolean;
    }>) => {
      const { backendId, workspaceId, source, path, patchId, reviewed } = action.payload;
      const key = workspaceReviewKey(backendId, workspaceId, source);
      if (!reviewed && state.reviewFileStatesByWorkspace[key]?.[path]?.patchId !== patchId) return;
      // Collapse on the explicit check action, so manually reopening stays open.
      saveReviewFileState(state, key, path, { patchId, reviewed, collapsed: reviewed });
    },
    setReviewFileCollapsed: (state, action: PayloadAction<{
      backendId: string | null; workspaceId: string; source?: StoredReviewSource; path: string; patchId: string; collapsed: boolean;
    }>) => {
      const { backendId, workspaceId, source, path, patchId, collapsed } = action.payload;
      const key = workspaceReviewKey(backendId, workspaceId, source);
      const previous = state.reviewFileStatesByWorkspace[key]?.[path];
      saveReviewFileState(state, key, path, { patchId, collapsed,
        reviewed: previous?.patchId === patchId && previous.reviewed });
    },
    reconcileReviewFileStates: (state, action: PayloadAction<{
      backendId: string | null; workspaceId: string; source?: StoredReviewSource; files: readonly { path: string; patchId: string; reviewUnavailable?: boolean }[];
    }>) => {
      const { backendId, workspaceId, source, files } = action.payload;
      const key = workspaceReviewKey(backendId, workspaceId, source);
      const saved = state.reviewFileStatesByWorkspace[key];
      if (!saved) return;
      const current = new Map(files.map((file) => [file.path, file]));
      for (const [path, fileState] of Object.entries(saved)) {
        const file = current.get(path);
        if (file?.patchId !== fileState.patchId || (file.reviewUnavailable && fileState.reviewed)) delete saved[path];
      }
      if (!Object.keys(saved).length) delete state.reviewFileStatesByWorkspace[key];
    },
    /** Attach an item, unless the same one is already attached. */
    addContextItem: (state, action: PayloadAction<ContextItem>) => {
      const incoming = action.payload;
      if (!state.contextItems.some((item) => isSameContextItem(item, incoming))) {
        state.contextItems.push(incoming);
        state.contextItemsByKey[state.composerContextKey] = state.contextItems;
      }
    },
    addContextItemForKey: (
      state,
      action: PayloadAction<{ key: string; item: ContextItem }>,
    ) => {
      const { key, item } = action.payload;
      const current = key === state.composerContextKey
        ? state.contextItems
        : state.contextItemsByKey[key] ?? [];
      if (current.some((existing) => isSameContextItem(existing, item))) return;
      const next = [...current, item];
      state.contextItemsByKey[key] = next;
      if (key === state.composerContextKey) state.contextItems = next;
    },
    /** Apply the composer context from the other trusted desktop renderer. */
    setContextItemsForKey: (
      state,
      action: PayloadAction<{ key: string; items: ContextItem[] }>,
    ) => {
      const { key, items } = action.payload;
      state.contextItemsByKey[key] = items;
      if (key === state.composerContextKey) state.contextItems = items;
    },
    /** An app update replaces only the previous context from that app instance. */
    replaceMcpAppContext: (
      state,
      action: PayloadAction<{ key: string; sessionId: string; items: ContextItem[] }>,
    ) => {
      const { key, sessionId, items } = action.payload;
      const current = key === state.composerContextKey ? state.contextItems : state.contextItemsByKey[key] ?? [];
      const next = [...current.filter((item) => item.kind !== "mcp-app" || item.sessionId !== sessionId),
        ...items.filter((item) => item.kind === "mcp-app" && item.sessionId === sessionId)];
      state.contextItemsByKey[key] = next;
      if (key === state.composerContextKey) state.contextItems = next;
    },
    /**
     * Detach by kind + key rather than by object identity: the caller usually
     * holds a copy from a render, not the instance in the store.
     */
    removeContextItem: (
      state,
      action: PayloadAction<{ kind: ContextKind; key: string; owner?: string }>,
    ) => {
      const { kind, key, owner = state.composerContextKey } = action.payload;
      const current = owner === state.composerContextKey ? state.contextItems : state.contextItemsByKey[owner] ?? [];
      const removed = current.find((item) => item.kind === kind && contextItemKey(item) === key);
      const next = current.filter(
        (item) => item.kind !== kind || contextItemKey(item) !== key,
      );
      if (removed?.kind === "mcp-app") {
        for (const item of next) {
          if (item.kind === "mcp-app" && item.sessionId === removed.sessionId) {
            item.updateId = `${removed.updateId}:removed:${removed.id}`;
          }
        }
      }
      state.contextItemsByKey[owner] = next;
      if (owner === state.composerContextKey) state.contextItems = next;
    },
    clearContextItems: (state) => {
      state.contextItems = [];
      state.contextItemsByKey[state.composerContextKey] = [];
    },
    openIssueTab: (state, action: PayloadAction<IssueWithEntity>) => {
      const entityId = action.payload.issue.entityId;
      if (!state.openIssueTabs.some((t) => t.issue.entityId === entityId)) {
        state.openIssueTabs.push(action.payload);
      }
      state.activeTab = `issue:${entityId}`;
    },
    closeIssueTab: (state, action: PayloadAction<string>) => {
      const entityId = action.payload;
      state.openIssueTabs = state.openIssueTabs.filter(
        (t) => t.issue.entityId !== entityId,
      );
      if (state.activeTab === `issue:${entityId}`) {
        state.activeTab = "editor";
      }
    },
    clearIssueTabs: (state) => {
      state.openIssueTabs = [];
    },
    openNewRunTab: (state) => {
      state.activeTab = "new-run";
    },
    closeNewRunTab: (state) => {
      if (state.activeTab === "new-run") {
        state.activeTab = "editor";
      }
    },
    openProviderAuthTerminal: {
      prepare: (request: { providerId: string; command: string }) => ({ payload: { ...request, id: crypto.randomUUID() } }),
      reducer: (state, action: PayloadAction<{ id: string; providerId: string; command: string }>) => {
        state.providerAuthTerminal = openProviderLogin(state.providerAuthTerminal, action.payload);
      },
    },
    markProviderAuthCommandSent: (state, action: PayloadAction<string | undefined>) => {
      state.providerAuthTerminal = acknowledgeProviderLogin(state.providerAuthTerminal, action.payload);
    },
    closeProviderAuthTerminal: (state, action: PayloadAction<string | undefined>) => {
      state.providerAuthTerminal = closeProviderLogin(state.providerAuthTerminal, action.payload);
    },
    setPendingReviewTarget: (state, action: PayloadAction<WorkspaceState["pendingReviewTarget"]>) => {
      state.pendingReviewTarget = action.payload;
    },
    clearPendingReviewTarget: (state) => {
      state.pendingReviewTarget = null;
    },
    setPendingRunId: (state, action: PayloadAction<string>) => {
      state.pendingRunId = action.payload;
    },
    clearPendingRunId: (state) => {
      state.pendingRunId = null;
    },
    setPendingAppEditWelcome: (state, action: PayloadAction<string>) => {
      state.pendingAppEditWelcomeRunId = action.payload;
    },
    consumePendingAppEditWelcome: (state, action: PayloadAction<string>) => {
      if (state.pendingAppEditWelcomeRunId === action.payload) state.pendingAppEditWelcomeRunId = null;
    },
    setSelectedCollectionId: (state, action: PayloadAction<string | null>) => {
      state.selectedCollectionId = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(transferRightPaneContext, (state, { payload: { fromKey, toKey, workspaceViewKey } }) => {
      // Advance the active composer in the same update that moves its split layout.
      if (workspaceViewKey && state.workspaceViewKey === workspaceViewKey && state.composerContextKey === fromKey) {
        activateComposerContext(state, toKey);
      }
    });
  },
});

export const {
  activateWorkspaceView,
  setComposerRunSpace,
  setRunHandoffPending,
  setComposerContextKey,
  setDraftText,
  setChatWorktree,
  setPrimaryChatDraft,
  setRunDirectoryDraft,
  clearRunDirectoryDraft,
  setMcpAppRunId,
  replaceMcpAppContext,
  forgetRunUiState,
  detachArchivedRun,
  forgetWorkspaceUiState,
  forgetWorkspaceChatDraft,
  setWorkspaceModel,
  rememberModelDisplayName,
  setConversationSettings,
  rememberSentModel,
  rememberRunSettings,
  beginRunSettingsIntent,
  transferConversationSettings,
  setWorkspaceThinkingEnabled,
  setSelectedFile,
  setEditorMinimized,
  revealInEditor,
  clearEditorReveal,
  setSelectedFileContent,
  setFileContentLoading,
  setFileContentError,
  clearSelectedFile,
  toggleExplorerPath,
  expandExplorerPaths,
  collapseAllExplorerPaths,
  setActiveTab,
  closeRunTab,
  detachAssistantRun,
  openReviewTab,
  setReviewMinimized,
  closeReviewTab,
  setReviewRunId,
  setReviewFileReviewed,
  setReviewFileCollapsed,
  reconcileReviewFileStates,
  addContextItem,
  addContextItemForKey,
  setContextItemsForKey,
  removeContextItem,
  clearContextItems,
  openIssueTab,
  closeIssueTab,
  clearIssueTabs,
  openNewRunTab,
  closeNewRunTab,
  openProviderAuthTerminal,
  markProviderAuthCommandSent,
  closeProviderAuthTerminal,
  setPendingReviewTarget,
  clearPendingReviewTarget,
  setPendingRunId,
  clearPendingRunId,
  setPendingAppEditWelcome,
  consumePendingAppEditWelcome,
  setSelectedCollectionId,
} = workspaceSlice.actions;

export default workspaceSlice.reducer;
