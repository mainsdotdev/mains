import { useAppSelector } from "@/lib/redux/hooks";
import { useTransportStatus } from "@/features/relay/hooks/use-backend-connection";

// Only report a live gesture for the selected chat on the current connection.
// One Redux update per state change, never one per stream delta or frame.
export function useAssistantAvatarActivity(ownerKey: string, runId: string | null) {
  const connected = useTransportStatus() === "connected";
  const live = useAppSelector(state => {
    const current = state.assistants.avatarActivity;
    return current?.ownerKey === ownerKey && current.runId === runId ? current.state : undefined;
  });
  return { connected, live };
}
