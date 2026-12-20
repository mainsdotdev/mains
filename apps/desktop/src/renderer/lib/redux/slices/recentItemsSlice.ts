import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { NewMenuKind } from "../../../../shared/new-menu";

// Resolve names and availability from the live libraries when New opens.
// Browser visits belong exclusively to the clearable native history.
interface Visit {
  kind: Exclude<NewMenuKind, "browser">;
  id: string;
  openedAt: number;
}

export interface RecentItemsState {
  byOwner: Record<string, Visit[]>;
  workspacesByOwner: Record<string, string[]>;
}

const initialState: RecentItemsState = { byOwner: {}, workspacesByOwner: {} };
export const RECENT_LIMIT = 30;
export const RECENT_WORKSPACE_LIMIT = 4;

const recentItems = createSlice({
  name: "recentItems",
  initialState,
  reducers: {
    recordVisit(state, { payload }: PayloadAction<Visit & { ownerKey: string }>) {
      const { ownerKey, ...visit } = payload;
      if (visit.kind === "workspace") {
        const previous = state.workspacesByOwner[ownerKey] ?? [];
        state.workspacesByOwner[ownerKey] = [visit.id, ...previous.filter(id => id !== visit.id)]
          .slice(0, RECENT_LIMIT);
        return;
      }
      const previous = state.byOwner[ownerKey] ?? [];
      state.byOwner[ownerKey] = [visit, ...previous.filter(item =>
        item.kind !== visit.kind || item.id !== visit.id)].slice(0, RECENT_LIMIT);
    },
  },
});

export const { recordVisit } = recentItems.actions;
export default recentItems.reducer;
