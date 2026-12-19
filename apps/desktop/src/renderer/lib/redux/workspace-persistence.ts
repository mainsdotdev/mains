import { createMigrate, createTransform, type PersistedState } from "redux-persist";
import storage from "redux-persist/lib/storage";
import type { FileNode } from "@/features/workspace/types/file-explorer";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import type { ReviewFileState, SentMessageModel, WorkspaceState } from "./slices/workspaceSlice";
import { isRunTab } from "@/features/workspace/lib/repo-utils";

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
};

export const workspacePersistConfig = {
  key: "workspace",
  storage,
  version: 5,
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
    "reviewFileStatesByWorkspace",
    "selectedFile",
    "editorMinimized",
    "explorerExpandedPaths",
    "sidebarTab",
    "activeTab",
    "openRunIds",
    "previousNonEditorTab",
    "openIssueTabs",
    "openSignalTabs",
    "openNoteTabs",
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
