import type { BackendDescriptor } from "@mains/contracts/backend";
import { CHANNELS } from "@mains/contracts/channels";
import { CHAT_WORKTREE_CAPABILITY, type ChatWorktreeSource } from "@mains/contracts/workspace-intake";
import { extractErrorMessage } from "@/lib/extract-error-message";
import type { AppDispatch } from "@/lib/redux";
import { workspaceApi } from "@/lib/redux/api";
import { getTransport } from "@/lib/transport";
import type { ContextItem } from "./composer-context";

export interface ChatWorktreeTarget {
  source: ChatWorktreeSource;
  accountId: string;
  rootPath: string;
}

/** The selected host prepares Git and applies the project’s setup policy.
 * The workspace mutation also publishes the new checkout to the sidebar. */
export async function prepareChatWorktree(
  dispatch: AppDispatch, target: ChatWorktreeTarget, accountId: string, assertCurrent: () => void,
) {
  const { source } = target;
  if (target.accountId !== accountId || !target.rootPath) throw new Error("Select the source workspace again.");
  const transport = getTransport();
  if (transport.kind === "ws") {
    const reply = await transport.invoke(CHANNELS.backend.describe);
    assertCurrent();
    const descriptor = reply.success ? reply.data as BackendDescriptor | undefined : undefined;
    if (!descriptor?.capabilities?.includes(CHAT_WORKTREE_CAPABILITY)) {
      throw new Error("Update Mains on the connected computer to start a chat in a new worktree.");
    }
  }
  const workspace = await dispatch(workspaceApi.endpoints.createWorkspaceFromSource.initiate(
    { accountId, source }, { track: false },
  )).unwrap().catch((error) => { throw new Error(extractErrorMessage(error, "Could not prepare the worktree.")); });
  assertCurrent();
  if (workspace.id !== source.operationId || workspace.id === source.workspaceId ||
      workspace.projectId !== source.projectId || workspace.accountId !== accountId ||
      !workspace.metadata?.worktree?.enabled || !workspace.rootPath || workspace.rootPath === target.rootPath ||
      workspace.isArchived || workspace.isReplica) {
    throw new Error("Could not verify the new worktree. Select the source workspace again.");
  }

  // File chips and editor references can be absolute. Keep external folders
  // explicit, but point references inside the source checkout at its copy.
  const root = target.rootPath.replace(/[/\\]+$/, "");
  const mapPath = (value: string) => value === root || value.startsWith(root + "/") || value.startsWith(root + "\\")
    ? workspace.rootPath + value.slice(root.length) : value;
  const mapContext = (item: ContextItem): ContextItem => {
    switch (item.kind) {
      case "file": return { ...item, fullPath: mapPath(item.fullPath) };
      case "code": return { ...item, filePath: mapPath(item.filePath) };
      case "review": return { ...item, absolutePath: mapPath(item.absolutePath) };
      default: return item;
    }
  };
  return { workspaceId: workspace.id, worktreeAttemptId: workspace.worktreeAttemptId, mapPath, mapContext };
}
