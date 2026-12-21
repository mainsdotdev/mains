import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { Viewport } from "@xyflow/react";

export interface PlaybookCamera {
  viewport: Viewport;
  width: number;
  height: number;
  structure: string;
  shift: { before: Viewport; after: Viewport } | null;
}

export interface PlaybookTab {
  id: string;
  title: string;
  runId?: string;
  selectedIds?: string[];
  showGrid?: boolean;
  pan?: boolean;
  camera?: PlaybookCamera;
  stepTest?: { open: boolean; input?: string };
}

export type PlaybookTabPatch = Partial<Omit<PlaybookTab, "id" | "runId">>;

interface TabKey { ownerKey: string; id: string }
export interface PlaybooksState {
  byOwner: Record<string, { tabs: PlaybookTab[]; lastId?: string }>;
}

// Session-only view state. Drafts and run data belong to the editor and RTK Query.
const initialState: PlaybooksState = { byOwner: {} };
const playbooksSlice = createSlice({
  name: "playbooks",
  initialState,
  reducers: {
    openPlaybookTab(state, { payload }: PayloadAction<TabKey & { title: string; runId?: string }>) {
      const { ownerKey, id, title, runId } = payload;
      const view = state.byOwner[ownerKey] ??= { tabs: [] };
      const tab = view.tabs.find(item => item.id === id);
      if (tab) {
        tab.title = title;
        tab.runId = runId;
      } else {
        view.tabs.push({ id, title, runId });
      }
      view.lastId = id;
    },
    updatePlaybookTab(state, { payload }: PayloadAction<TabKey & { patch: PlaybookTabPatch }>) {
      const tab = state.byOwner[payload.ownerKey]?.tabs.find(item => item.id === payload.id);
      if (!tab) return;
      const { patch } = payload;
      if ("selectedIds" in patch && (patch.selectedIds?.length !== 1 || patch.selectedIds[0] !== tab.selectedIds?.[0])) {
        delete tab.stepTest;
      }
      Object.assign(tab, patch);
    },
    closePlaybookTab(state, { payload }: PayloadAction<TabKey>) {
      const view = state.byOwner[payload.ownerKey];
      if (!view) return;
      const index = view.tabs.findIndex(tab => tab.id === payload.id);
      if (index < 0) return;
      view.tabs.splice(index, 1);
      if (view.lastId === payload.id) view.lastId = (view.tabs[index] ?? view.tabs[index - 1])?.id;
    },
  },
});

export const { openPlaybookTab, updatePlaybookTab, closePlaybookTab } = playbooksSlice.actions;
export default playbooksSlice.reducer;
