import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export function terminalWorkspaceKey(backendId: string, workspaceId: string): string {
  return JSON.stringify([backendId, workspaceId]);
}

type Selection = { key: string; id: string };

// Requests can precede the workspace route or its catalog refresh. Only the
// owning workspace consumes them. Terminal output stays in the backend.
const terminalSlice = createSlice({
  name: "terminal",
  initialState: {
    selectedByWorkspace: {} as Record<string, string>,
    pendingByWorkspace: {} as Record<string, string[]>,
  },
  reducers: {
    requestTerminal(state, { payload: { key, id } }: PayloadAction<Selection>) {
      const pending = state.pendingByWorkspace[key] ??= [];
      if (!pending.includes(id)) pending.push(id);
    },
    selectTerminal(state, { payload: { key, id } }: PayloadAction<Selection>) {
      state.selectedByWorkspace[key] = id;
      const pending = state.pendingByWorkspace[key];
      if (pending) state.pendingByWorkspace[key] = pending.filter(item => item !== id);
    },
    forgetTerminal(state, { payload: { key, id } }: PayloadAction<Selection>) {
      if (state.selectedByWorkspace[key] === id) delete state.selectedByWorkspace[key];
      const pending = state.pendingByWorkspace[key];
      if (pending) state.pendingByWorkspace[key] = pending.filter(item => item !== id);
    },
  },
});

export const { requestTerminal, selectTerminal, forgetTerminal } = terminalSlice.actions;
export default terminalSlice.reducer;
