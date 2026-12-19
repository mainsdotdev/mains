import { runOwnerKey } from "../../../../shared/ui-state-keys";

export function mateChatKey(backendId: string | null, id: string, runId?: string | null) {
  return runId && runId !== "new" ? runOwnerKey(backendId, runId) : `${backendId ?? "local"}:assistant:${id}:draft`;
}

export const ASSISTANT_INFO_TABS = [
  { value: "profile", label: "Overview" },
  { value: "tools", label: "Tools" },
  { value: "chats", label: "Chats" },
  { value: "memory", label: "Memory" },
  { value: "tasks", label: "Assignments" },
  { value: "routines", label: "Routines" },
] as const;

export type AssistantInfoTab = typeof ASSISTANT_INFO_TABS[number]["value"];

export function assistantHref(assistantId: string, runId?: string | null, tab?: AssistantInfoTab): string {
  const params = new URLSearchParams({ assistant: assistantId });
  if (runId) params.set("run", runId);
  if (tab) params.set("tab", tab);
  return `/assistants?${params}`;
}

// An explicit conversation selection takes precedence over saved details.
export function assistantChatHref(assistantId: string, runId?: string | null) {
  return assistantHref(assistantId, runId) + "&panel=closed";
}

export function assistantTeamGroupKey(backendId: string | null, accountId: string, teamId: string | null): string {
  return JSON.stringify([backendId ?? "local", accountId, "mate-team", teamId]);
}

export function assistantTeamWorkHref(teamId: string): string {
  return `/assistants?${new URLSearchParams({ team: teamId })}`;
}
