import { createMigrate, createTransform, type PersistedState } from "redux-persist";
import storage from "redux-persist/lib/storage";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { FileNode } from "@/features/workspace/types/file-explorer";
import { DEFAULT_PI_PERMISSION_MODE, type ConversationSettings } from "@mains/contracts/run-settings";
import type { ReviewFileState, SentMessageModel, WorkspaceState } from "./slices/workspaceSlice";
import { isNoteTab, isRunTab, isSignalTab } from "@/features/workspace/lib/repo-utils";

// Conversation preferences are canonical backend data; drafts and the last-used
// new-run defaults also survive renderer restarts locally.
function draftSettingsOnly(settings: Record<string, ConversationSettings>) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => {
    try { return JSON.parse(key)?.[1] === "draft"; } catch { return false; }
  }));
}
const conversationSettingsTransform = createTransform(
  draftSettingsOnly, draftSettingsOnly, { whitelist: ["conversationSettingsByKey"] },
);

// Generated diffs have no file to reload: their content only lives in the
// current renderer. Apply on both save and restore for states saved before this
// transform existed.
const selectedFileTransform = createTransform<FileNode | null, FileNode | null>(
  (file) => file?.extension === "diff" ? null : file,
  (file) => file?.extension === "diff" ? null : file,
  { whitelist: ["selectedFile"] },
);

interface LegacyNoteTabs {
  activeTab?: string;
  previousNonEditorTab?: string | null;
  openRunIds?: string[];
  openNoteTabs?: unknown;
}

function removeReviewNoteTabs<T extends LegacyNoteTabs>(view: T): T {
  const next = { ...view };
  delete next.openNoteTabs;
  if (next.activeTab && isNoteTab(next.activeTab)) next.activeTab = "editor";
  if (next.previousNonEditorTab && isNoteTab(next.previousNonEditorTab)) next.previousNonEditorTab = null;
  if (next.openRunIds) next.openRunIds = next.openRunIds.filter((tab) => !isNoteTab(tab));
  return next;
}

type LegacySignalTabs = Omit<LegacyNoteTabs, "openNoteTabs"> & { openSignalTabs?: unknown };

function removeSignalTabs<T extends LegacySignalTabs>(view: T): T {
  const next = { ...view };
  delete next.openSignalTabs;
  if (next.activeTab && isSignalTab(next.activeTab)) next.activeTab = "editor";
  if (next.previousNonEditorTab && isSignalTab(next.previousNonEditorTab)) next.previousNonEditorTab = null;
  if (next.openRunIds) next.openRunIds = next.openRunIds.filter((tab) => !isSignalTab(tab));
  return next;
}

type LegacyWorkspacePanel = { sidebarTab?: unknown; selectedFile?: FileNode | null };

function removeWorkspacePanel<T extends LegacyWorkspacePanel>(view: T): T {
  const next = { ...view };
  delete next.sidebarTab;
  // Older snapshots could retain the virtual file opened from Changes. Its diff
  // content lived only in the previous session, so it cannot be loaded on reopen.
  if (next.selectedFile?.extension === "diff") next.selectedFile = null;
  return next;
}

const workspaceMigrations = {
  // Older builds saved the selected subagent for each run. That selection is
  // now only component state, so remove existing entries during rehydration.
  0: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state };
    delete (next as { selectedSubagentIdByRun?: unknown }).selectedSubagentIdByRun;
    return next;
  },
  1: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & {
      reviewedFilesByWorkspace?: Record<string, Record<string, string>>;
      reviewFileStatesByWorkspace?: Record<string, Record<string, ReviewFileState>>;
    };
    next.reviewFileStatesByWorkspace ??= Object.fromEntries(
      Object.entries(next.reviewedFilesByWorkspace ?? {}).map(([key, files]) => [key,
        Object.fromEntries(Object.entries(files).map(([path, patchId]) => [path, { patchId, reviewed: true, collapsed: true }])),
      ]),
    );
    delete next.reviewedFilesByWorkspace;
    return next;
  },
  2: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & { activeTab?: string; openRunIds?: string[] };
    next.openRunIds ??= next.activeTab && isRunTab(next.activeTab) ? [next.activeTab] : [];
    return next;
  },
  3: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & {
      draftTextByKey?: Record<string, string>;
      composerContextKey?: string;
    };
    if (!next.draftTextByKey) return next;
    const drafts = { ...next.draftTextByKey };
    const activeKey = next.composerContextKey;
    const keys = activeKey && drafts[activeKey]
      ? [activeKey, ...Object.keys(drafts).filter((key) => key !== activeKey)]
      : Object.keys(drafts);
    for (const key of keys) {
      let parts: unknown;
      try { parts = JSON.parse(key); } catch { continue; }
      if (!Array.isArray(parts) || parts.length !== 6 || parts[1] !== "atlas-image" ||
        typeof parts[3] !== "string" || parts[4] !== "new") continue;
      parts[3] = null;
      const sharedKey = JSON.stringify(parts);
      if (!drafts[sharedKey] && drafts[key]) {
        drafts[sharedKey] = drafts[key];
        delete drafts[key];
        if (key === activeKey) next.composerContextKey = sharedKey;
      }
    }
    next.draftTextByKey = drafts;
    return next;
  },
  // Consolidate the old Space/provider snapshots without losing open chats.
  // Keep the on-screen editor and selection when multiple profiles shared a repo.
  4: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & Partial<WorkspaceState>;
    const mergedKey = (key: string) => {
      try {
        const parts = JSON.parse(key);
        if (Array.isArray(parts) && parts.length === 5) return JSON.stringify([parts[0], null, null, parts[3], parts[4]]);
      } catch { /* Preserve unrelated legacy entries. */ }
      return key;
    };
    const views: WorkspaceState["workspaceViews"] = {};
    for (const [key, view] of Object.entries(next.workspaceViews ?? {})) {
      // The top-level state supersedes the last snapshot of the active view.
      if (key === next.workspaceViewKey) continue;
      const id = mergedKey(key);
      const prior = views[id];
      const ids = view.openRunIds ?? (isRunTab(view.activeTab) ? [view.activeTab] : []);
      views[id] = { ...view, openRunIds: [...new Set([...(prior?.openRunIds ?? []), ...ids])] };
    }
    if (next.workspaceViewKey) {
      next.workspaceViewKey = mergedKey(next.workspaceViewKey);
      next.openRunIds = [...new Set([...(views[next.workspaceViewKey]?.openRunIds ?? []), ...(next.openRunIds ?? [])])];
    }
    next.workspaceViews = views;
    return next;
  },
  5: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & Partial<WorkspaceState> & {
      lastSentModelByBackend?: Record<string, SentMessageModel>;
    };
    next.recentSentModelsByBackend ??= Object.fromEntries(
      Object.entries(next.lastSentModelByBackend ?? {}).map(([backend, sent]) => [backend, [sent]]),
    );
    delete next.lastSentModelByBackend;
    return next;
  },
  6: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & {
      sidebarTab?: string;
      workspaceViews?: Record<string, { sidebarTab?: string }>;
    };
    if (next.sidebarTab === "reviews") next.sidebarTab = "files";
    if (next.workspaceViews) {
      next.workspaceViews = Object.fromEntries(
        Object.entries(next.workspaceViews).map(([key, view]) => [
          key, view.sidebarTab === "reviews" ? { ...view, sidebarTab: "files" } : view,
        ]),
      );
    }
    return next;
  },
  7: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = removeReviewNoteTabs(state as NonNullable<PersistedState> & LegacyNoteTabs & {
      workspaceViews?: Record<string, LegacyNoteTabs>;
    });
    if (next.workspaceViews) {
      next.workspaceViews = Object.fromEntries(
        Object.entries(next.workspaceViews).map(([key, view]) => [key, removeReviewNoteTabs(view)]),
      );
    }
    return next;
  },
  8: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = removeSignalTabs(state as NonNullable<PersistedState> & LegacySignalTabs & {
      workspaceViews?: Record<string, LegacySignalTabs>;
    });
    if (next.workspaceViews) {
      next.workspaceViews = Object.fromEntries(
        Object.entries(next.workspaceViews).map(([key, view]) => [key, removeSignalTabs(view)]),
      );
    }
    return next;
  },
  9: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = removeWorkspacePanel(state as NonNullable<PersistedState> & LegacyWorkspacePanel & {
      workspaceViews?: Record<string, LegacyWorkspacePanel>;
    });
    if (next.workspaceViews) {
      next.workspaceViews = Object.fromEntries(
        Object.entries(next.workspaceViews).map(([key, view]) => [key, removeWorkspacePanel(view)]),
      );
    }
    return next;
  },
  10: (state: PersistedState): PersistedState => {
    if (!state) return state;
    const next = { ...state } as NonNullable<PersistedState> & Partial<WorkspaceState>;
    // Ask was the only Pi setting. Update cached defaults, keeping drafts with text intact.
    for (const field of ["lastRunSettingsByProvider", "conversationSettingsByKey"] as const) {
      if (!next[field]) continue;
      const entries = { ...next[field] };
      for (const [key, settings] of Object.entries(entries)) {
        if (settings?.config?.permissionMode !== "default") continue;
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { continue; }
        if (!Array.isArray(parts)) continue;
        const isPi = field === "lastRunSettingsByProvider"
          ? parts.length === 2 && parts[1] === PROVIDER_IDS.pi
          : parts[1] === "draft" && parts[3] === PROVIDER_IDS.pi && !next.draftTextByKey?.[key];
        if (isPi) {
          entries[key] = { ...settings, config: { ...settings.config, permissionMode: DEFAULT_PI_PERMISSION_MODE } };
        }
      }
      next[field] = entries;
    }
    return next;
  },
};

export const workspacePersistConfig = {
  key: "workspace",
  storage,
  version: 10,
  migrate: createMigrate(workspaceMigrations),
  transforms: [selectedFileTransform, conversationSettingsTransform],
  whitelist: [
    "selectedModelByProvider",
    "modelDisplayNameByKey",
    "conversationSettingsByKey",
    "lastRunSettingsByProvider",
    "recentSentModelsByBackend",
    "selectedProviderId",
    "thinkingEnabled",
    "activeWorkspaceIdByProvider",
    "lastWorkspaceByBackend",
    "workspaceViewKey",
    "workspaceViews",
    "primaryChatDraftByView",
    "reviewFileStatesByWorkspace",
    "selectedFile",
    "editorMinimized",
    "explorerExpandedPaths",
    "activeTab",
    "openRunIds",
    "previousNonEditorTab",
    "openIssueTabs",
    "reviewTabOpen",
    "reviewMinimized",
    "reviewRunId",
    "composerContextKey",
    "draftTextByKey",
    "runDirectoryDrafts",
    "mcpAppRunIdByKey",
    "selectedCollectionId",
  ],
};
