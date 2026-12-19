import { createTransform } from "redux-persist";
import storage from "redux-persist/lib/storage";
import { lastPreviewId, layoutForPreview } from "@/components/layout/split/layout";
import { pullRequestPreviewTab } from "@/features/pull-requests/lib/pull-request-preview-tab";
import type { PreviewState, PreviewTab } from "./slices/previewSlice";

type Groups = PreviewState["byOwner"];

// Browser contents and navigation history belong to the main process. MCP app
// sessions and object URLs cannot be reopened by a new renderer.
function restorableTab(tab: PreviewTab): PreviewTab | null {
  switch (tab.kind) {
    case "app": return null;
    case "browser":
      return { kind: "browser", id: tab.id, title: tab.title, faviconUrl: null, isLoading: false, isCrashed: false };
    case "pull-request": return pullRequestPreviewTab(tab.url);
    case "document": {
      const { path, fileName, docType, byteSize, runTextFile } = tab.doc;
      if (!path || /^(blob|data|https?):/i.test(path)) return null;
      return { kind: "document", id: tab.id, doc: { path, fileName, docType, byteSize, runTextFile } };
    }
  }
}

export function persistablePreviewGroups(groups: Groups): Groups {
  const saved: Groups = {};
  for (const [key, group] of Object.entries(groups)) {
    if (key === "default") continue;
    const tabs = group.tabs.map(restorableTab).filter((tab): tab is PreviewTab => !!tab);
    // Losing a transient app must not reopen a file the user minimized.
    const selected = tabs.find(tab => tab.id === group.activeTabId)?.id;
    const remaining = group.split && lastPreviewId(group.split.layout, new Set(tabs.map(tab => tab.id)));
    const activeTabId = selected ?? remaining ?? tabs[0]?.id ?? null;
    const open = group.open && !!activeTabId && (!group.split || !!selected || !!remaining);
    const layout = group.split && layoutForPreview(group.split.layout, tabs, activeTabId, open);
    const split = group.split && layout && layout.panes.length > 1 ? { ...group.split, layout } : undefined;
    if (split || tabs.length) saved[key] = { tabs, activeTabId, open, expanded: open && group.expanded, split };
  }
  return saved;
}

export const previewPersistConfig = {
  key: "preview",
  storage,
  version: 1,
  whitelist: ["byOwner"],
  transforms: [createTransform(persistablePreviewGroups, persistablePreviewGroups, { whitelist: ["byOwner"] })],
};
