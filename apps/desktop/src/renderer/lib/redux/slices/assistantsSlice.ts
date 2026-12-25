import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { AssistantAvatarState } from "@/features/assistants/lib/assistant-avatar-activity";
import type { AssistantInfoTab } from "@/features/assistants/lib/assistant-navigation";

export interface AssistantConversationView {
  runIds: string[];
  activeRunId: string;
  draftOpen: boolean;
}

interface AssistantPanelView {
  open: boolean;
  tab: AssistantInfoTab;
}

interface AssistantScreenView {
  lastActiveMateId: string | null;
  panels: Record<string, AssistantPanelView>;
}

export interface AssistantsState {
  views: Record<string, AssistantConversationView>;
  screens: Record<string, AssistantScreenView>;
  avatarActivity?: { ownerKey: string; runId: string | null; state: AssistantAvatarState };
}

export function assistantAccountOwner(backendId: string, accountId: string): string {
  return JSON.stringify([backendId, accountId]);
}

export function assistantConversationOwner(backendId: string, accountId: string, assistantId: string): string {
  return JSON.stringify([backendId, accountId, assistantId]);
}

export function closeAssistantTab(view: AssistantConversationView, id: string): AssistantConversationView {
  const index = id === "new" ? view.runIds.length : view.runIds.indexOf(id);
  const runIds = view.runIds.filter(runId => runId !== id);
  let draftOpen = id === "new" ? false : view.draftOpen;
  let activeRunId = view.activeRunId;
  if (activeRunId === id) {
    activeRunId = runIds[Math.max(0, Math.min(index, runIds.length - 1))] ?? "new";
    if (activeRunId === "new") draftOpen = true;
  }
  return { runIds, draftOpen, activeRunId };
}

const assistantsSlice = createSlice({
  name: "assistants",
  initialState: { views: {}, screens: {} } as AssistantsState,
  reducers: {
    rememberAssistantScreen(state, { payload }: PayloadAction<{
      accountKey: string; assistantId: string; archived: boolean; panel: AssistantPanelView;
    }>) {
      const { accountKey, assistantId, archived, panel } = payload;
      const screen = state.screens[accountKey] ??= { lastActiveMateId: null, panels: {} };
      if (!archived) screen.lastActiveMateId = assistantId;
      const previous = screen.panels[assistantId];
      if (previous?.open !== panel.open || previous.tab !== panel.tab) screen.panels[assistantId] = panel;
    },
    reportAssistantAvatar(state, { payload }: PayloadAction<{ ownerKey: string; runId: string | null; state?: AssistantAvatarState }>) {
      const { ownerKey, runId, state: activity } = payload;
      const current = state.avatarActivity;
      const sameChat = current?.ownerKey === ownerKey && current.runId === runId;
      if (!activity) {
        if (sameChat) delete state.avatarActivity;
      } else if (!sameChat || current.state !== activity) {
        state.avatarActivity = { ownerKey, runId, state: activity };
      }
    },
    visitAssistantConversation(state, { payload }: PayloadAction<{ ownerKey: string; runId: string; initialIds: string[] }>) {
      const current = state.views[payload.ownerKey] ??= { runIds: [...payload.initialIds], activeRunId: payload.runId, draftOpen: false };
      if (payload.runId === "new") current.draftOpen = true;
      else if (!current.runIds.includes(payload.runId)) current.runIds.push(payload.runId);
      current.activeRunId = payload.runId;
      // Keep lightweight conversation identities, bounded independently of history.
      while (Object.keys(state.views).length > 128) delete state.views[Object.keys(state.views)[0]];
    },
    closeAssistantConversation(state, { payload }: PayloadAction<{ ownerKey: string; runId: string }>) {
      const current = state.views[payload.ownerKey];
      if (current) state.views[payload.ownerKey] = closeAssistantTab(current, payload.runId);
    },
    replaceAssistantConversationDraft(state, { payload }: PayloadAction<{ ownerKey: string; runId: string }>) {
      const current = state.views[payload.ownerKey] ??= { runIds: [], activeRunId: payload.runId, draftOpen: false };
      if (!current.runIds.includes(payload.runId)) current.runIds.push(payload.runId);
      current.draftOpen = false;
      current.activeRunId = payload.runId;
    },
  },
});

export const { rememberAssistantScreen, reportAssistantAvatar, visitAssistantConversation, closeAssistantConversation, replaceAssistantConversationDraft } = assistantsSlice.actions;
export default assistantsSlice.reducer;
