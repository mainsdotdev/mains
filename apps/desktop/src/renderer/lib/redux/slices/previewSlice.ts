import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { focusPane, hidePane, initialLayout, lastPreviewId, layoutForPreview, openPane, previewKey, promotePane, type Layout } from "@/components/layout/split/layout";
import type { DocumentViewerDoc } from "./appSettingsSlice";
import type { PrRefInput } from "../api/pullRequestsApi";
import { forgetRunRightPane, forgetWorkspaceRightPanes } from "./appSettingsSlice";
import { transferRightPaneContext } from "../pane-actions";
import { isWorkspaceDraftOwnerKey, runOwnerKey, workspaceBrowserExpansionKey } from "../../../../shared/ui-state-keys";

export type PreviewTab =
  | { kind: "browser"; id: string; title: string; faviconUrl: string | null; isLoading: boolean; isCrashed: boolean; isHtmlPreview?: true }
  | { kind: "document"; id: string; doc: DocumentViewerDoc }
  | { kind: "app"; id: string; title: string }
  | { kind: "pull-request"; id: string; title: string; prRef: PrRefInput; url: string };

export interface PreviewGroup {
  tabs: PreviewTab[];
  activeTabId: string | null;
  open: boolean;
  expanded: boolean;
  split?: { id?: string; owner?: string; layout: Layout };
}

export const EMPTY_PREVIEW_GROUP: PreviewGroup = { tabs: [], activeTabId: null, open: false, expanded: false };
export interface PreviewState { byOwner: Record<string, PreviewGroup> }
const initialState: PreviewState = { byOwner: {} };

function groupFor(state: PreviewState, ownerKey: string): PreviewGroup {
  return state.byOwner[ownerKey] ??= { ...EMPTY_PREVIEW_GROUP, tabs: [] };
}

function activateTab(group: PreviewGroup, id: string) {
  group.activeTabId = id;
  group.open = true;
  // Preview-only groups need no account-specific companion state.
  const split = group.split ??= { layout: initialLayout };
  split.layout = openPane(split.layout, { kind: "preview", id });
}

function removeTab(group: PreviewGroup, id: string) {
  const index = group.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  group.tabs.splice(index, 1);
  if (group.split) {
    group.split.layout = hidePane(group.split.layout, previewKey(id), true);
    if (group.split.layout.panes.length === 1) delete group.split;
  }
  if (group.activeTabId === id) {
    const remaining = group.split && lastPreviewId(group.split.layout);
    group.activeTabId = remaining ?? group.tabs[Math.min(index, group.tabs.length - 1)]?.id ?? null;
    if (!remaining) group.open = false;
  }
  if (!group.open) group.expanded = false;
}

function mergePreviewGroup(state: PreviewState, source: PreviewGroup, toKey: string) {
  const target = state.byOwner[toKey];
  if (target) {
    // A browser sync or background PR can arrive before the first send
    // completes. Keep the draft's order and selection even when minimized.
    const ids = new Set(source.tabs.map(tab => tab.id));
    target.tabs = [...source.tabs, ...target.tabs.filter(tab => !ids.has(tab.id))];
    if (source.activeTabId && (source.open || !target.open)) {
      target.open = source.open;
      target.expanded = source.expanded;
      target.activeTabId = source.activeTabId;
    }
    if (source.split) {
      if (target.split && (!source.split.owner || target.split.owner === source.split.owner)) {
        // A preview-only draft can arrive after the run's editors.
        source.split.owner ??= target.split.owner;
        source.split.id ??= target.split.id;
        // Keep any extra editors in an existing destination draft parked.
        const panes = source.split.layout.panes;
        for (const pane of target.split.layout.panes) {
          if (!panes.some(item => item.key === pane.key)) panes.push(pane);
        }
      }
      target.split = source.split;
    }
  } else state.byOwner[toKey] = source;
  const moved = state.byOwner[toKey];
  if (moved.split) {
    moved.split.layout = layoutForPreview(moved.split.layout, moved.tabs, moved.activeTabId, moved.open);
  }
}

const previewSlice = createSlice({
  name: "preview",
  initialState,
  reducers: {
    // Closing the primary Mate moves its neighbours with the next chat.
    // Documents and MCP sessions remain bound to their original conversation.
    moveMatePanes(state, { payload: { fromKey, toKey, nextKey } }: PayloadAction<{ fromKey: string; toKey: string; nextKey?: string }>) {
      const source = state.byOwner[fromKey];
      if (!source?.split || fromKey === toKey) return;
      const tabs = source.tabs.filter(tab => tab.kind === "browser");
      const layout = nextKey ? promotePane(source.split.layout, nextKey) : source.split.layout;
      const remaining = layoutForPreview(layout, tabs, null, source.open);
      const selected = lastPreviewId(remaining);
      const split = { ...source.split, layout: remaining };
      delete source.split;
      source.tabs = source.tabs.filter(tab => tab.kind !== "browser");
      if (!source.tabs.length) delete state.byOwner[fromKey];
      else if (!source.tabs.some(tab => tab.id === source.activeTabId)) {
        source.activeTabId = source.tabs[0].id;
        source.open = false;
        source.expanded = false;
      }
      if (remaining.panes.length > 1) mergePreviewGroup(state, {
        tabs, activeTabId: selected ?? tabs[0]?.id ?? null, open: !!selected, expanded: false, split,
      }, toKey);
    },
    promoteWorkspaceChatPane(state, { payload: { fromKey, toKey, nextKey, previousRunId } }:
      PayloadAction<{ fromKey: string; toKey: string; nextKey: string; previousRunId: string | null }>) {
      const source = state.byOwner[fromKey];
      const split = source?.split;
      const next = split?.layout.panes.find(pane => pane.key === nextKey);
      if (!split || next?.kind !== "chat" || fromKey === toKey) return;
      const target = groupFor(state, toKey);
      const promoted = promotePane(split.layout, nextKey);
      // Preview resources follow their conversation. Keep destination companions parked
      // behind the visible panes, except chats already represented in this group.
      const panes = [...promoted.panes];
      if (target.split && target.split.owner === split.owner) {
        const chatIds = new Set([previousRunId, next.runId,
          ...panes.flatMap(pane => pane.kind === "chat" ? [pane.runId] : [])].filter(Boolean));
        for (const pane of target.split.layout.panes) {
          if (panes.some(item => item.key === pane.key) || (pane.kind === "chat" && pane.runId && chatIds.has(pane.runId))) continue;
          panes.push(pane);
        }
      }
      delete source.split;
      const layout = focusPane(layoutForPreview({ ...promoted, panes }, target.tabs, target.activeTabId, target.open), "main");
      if (layout.panes.length > 1) target.split = { ...split, layout };
      else delete target.split;
    },
    saveSplitLayout(state, { payload }: PayloadAction<{ ownerKey: string; split: NonNullable<PreviewGroup["split"]> }>) {
      const group = groupFor(state, payload.ownerKey);
      if (payload.split.layout.panes.length === 1) delete group.split;
      else group.split = payload.split;
      if (payload.split.layout.panes.some(pane => pane.kind === "preview")) {
        const selected = lastPreviewId(payload.split.layout);
        group.open = !!selected;
        if (selected) group.activeTabId = selected;
      }
    },
    openPreviewTab(state, { payload }: PayloadAction<{ ownerKey: string; tab: PreviewTab; activate?: boolean }>) {
      const group = groupFor(state, payload.ownerKey);
      const incoming = payload.tab;
      const index = group.tabs.findIndex((tab) => tab.id === incoming.id ||
        (tab.kind === "document" && incoming.kind === "document" && tab.doc.path === incoming.doc.path));
      const id = index < 0 ? incoming.id : group.tabs[index].id;
      if (index < 0) group.tabs.push(payload.tab);
      else group.tabs[index] = { ...payload.tab, id };
      if (payload.activate !== false) {
        activateTab(group, id);
      } else if (!group.activeTabId) {
        group.activeTabId = id;
      }
    },
    selectPreviewTab(state, { payload }: PayloadAction<{ ownerKey: string; id: string }>) {
      const group = state.byOwner[payload.ownerKey];
      if (!group?.tabs.some((tab) => tab.id === payload.id)) return;
      activateTab(group, payload.id);
    },
    closePreviewTab(state, { payload }: PayloadAction<{ ownerKey: string; id: string }>) {
      const group = state.byOwner[payload.ownerKey];
      if (group) removeTab(group, payload.id);
    },
    setPreviewOpen(state, { payload }: PayloadAction<{ ownerKey: string; open: boolean }>) {
      const group = groupFor(state, payload.ownerKey);
      group.open = payload.open && group.tabs.length > 0;
      if (group.split) group.split.layout = layoutForPreview(group.split.layout, group.tabs, group.activeTabId, group.open);
    },
    setPreviewExpanded(state, { payload }: PayloadAction<{ ownerKey: string; expanded: boolean }>) {
      groupFor(state, payload.ownerKey).expanded = payload.expanded;
    },
    transferPreviewTab(state, { payload: { fromKey, toKey, id } }: PayloadAction<{ fromKey: string; toKey: string; id: string }>) {
      if (fromKey === toKey) return;
      const source = state.byOwner[fromKey];
      const tab = source?.tabs.find((item) => item.id === id);
      if (!tab) return;
      const target = groupFor(state, toKey);
      if (!target.tabs.some((item) => item.id === id)) target.tabs.push(tab);
      if (source.activeTabId === id && source.open) activateTab(target, id);
      else if (!target.activeTabId) target.activeTabId = id;
      removeTab(source, id);
    },
    syncBrowserPreviewTabs(state, { payload }: PayloadAction<{
      ownerKey: string; tabs: Extract<PreviewTab, { kind: "browser" }>[];
      activeTabId: string; activate?: boolean;
    }>) {
      if (!payload.tabs.length && !state.byOwner[payload.ownerKey]) return;
      const group = groupFor(state, payload.ownerKey);
      const ids = new Set(payload.tabs.map((tab) => tab.id));
      for (const tab of [...group.tabs]) if (tab.kind === "browser" && !ids.has(tab.id)) removeTab(group, tab.id);
      for (const tab of payload.tabs) {
        const index = group.tabs.findIndex((item) => item.id === tab.id);
        if (index < 0) group.tabs.push(tab);
        else group.tabs[index] = tab;
      }
      if (payload.activate && ids.has(payload.activeTabId)) {
        activateTab(group, payload.activeTabId);
      } else if (!group.activeTabId) {
        group.activeTabId = ids.has(payload.activeTabId) ? payload.activeTabId : group.tabs[0]?.id ?? null;
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase(transferRightPaneContext, (state, { payload: { fromKey, toKey } }) => {
      const source = state.byOwner[fromKey];
      if (!source || fromKey === toKey) return;
      mergePreviewGroup(state, source, toKey);
      delete state.byOwner[fromKey];
    });
    builder.addCase(forgetRunRightPane, (state, { payload }) => {
      delete state.byOwner[runOwnerKey(payload.backendId, payload.runId)];
    });
    builder.addCase(forgetWorkspaceRightPanes, (state, { payload }) => {
      delete state.byOwner[workspaceBrowserExpansionKey(payload.backendId, payload.workspaceId)];
      for (const key of Object.keys(state.byOwner)) {
        if (isWorkspaceDraftOwnerKey(key, payload.backendId, payload.workspaceId)) delete state.byOwner[key];
      }
    });
  },
});

export const { moveMatePanes, promoteWorkspaceChatPane, saveSplitLayout, openPreviewTab, selectPreviewTab, closePreviewTab, setPreviewOpen, setPreviewExpanded, transferPreviewTab, syncBrowserPreviewTabs } = previewSlice.actions;
export default previewSlice.reducer;
