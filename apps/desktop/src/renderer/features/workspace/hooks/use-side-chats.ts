import { useListRecentRunsQuery, type Run } from "@/lib/redux/api";

export function useSideChats(parent: Run, enabled = true) {
  const { currentData } = useListRecentRunsQuery(
    { accountId: parent.accountId, mode: "developer", sideChatParentId: parent.id },
    { skip: !enabled || !parent.workspaceId || !!parent.sideChatParentId || parent.isArchived },
  );
  // Older backends may return the ordinary recent list. Only show children
  // belonging to this conversation on its owning backend.
  return (currentData ?? []).filter(child =>
    !child.isArchived && child.sideChatParentId === parent.id &&
    child.accountId === parent.accountId && child.workspaceId === parent.workspaceId &&
    !!child.isReplica === !!parent.isReplica && child.ownerBackendId === parent.ownerBackendId);
}
