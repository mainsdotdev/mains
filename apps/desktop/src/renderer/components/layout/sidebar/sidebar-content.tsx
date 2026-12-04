import type { CSSProperties, MouseEvent } from "react";
import WorkspacesList from "./workspace-list";
import { SidebarChatList } from "./chat-list";
import { DeveloperChatList } from "./developer-chat-list";
import { useAppSelector } from "@/lib/redux/hooks";
import { useSidebarConfig } from "@/hooks/use-sidebar-config";
import type { PendingWorkspaceClone } from "@/hooks/use-sidebar-actions";
import type {
  Workspace as WorkspaceResponse,
  WorkspaceGitState,
} from "@/lib/redux/api/workspaceApi";

const EMPTY_WORKSPACES: WorkspaceResponse[] = [];

interface SidebarContentProps {
  workspaces: WorkspaceResponse[];
  pendingClones: PendingWorkspaceClone[];
  onCancelClone: (id: string) => void;
  onRetryClone: (id: string) => void;
  onDismissClone: (id: string) => void;
  gitStateByWorkspaceId: ReadonlyMap<string, WorkspaceGitState>;
  isLoadingWorkspaces: boolean;
  onDeleteWorkspace?: (workspaceId: string, e: MouseEvent) => void;
  onArchiveWorkspace?: (workspaceId: string) => void;
  /** The chat list filters itself; the workspace list arrives pre-filtered. */
  searchQuery: string;
  onAddProject: () => void;
  onNewChatInCollection: (collectionId: string) => void;
  onCreateCollection: () => void;
  /** Opens the clone dialog for a repository that exists only on another device. */
  onCloneRepository?: (url: string) => void;
}

export function SidebarContent({
  workspaces = EMPTY_WORKSPACES,
  pendingClones,
  onCancelClone,
  onRetryClone,
  onDismissClone,
  gitStateByWorkspaceId,
  isLoadingWorkspaces = false,
  onDeleteWorkspace,
  onArchiveWorkspace,
  searchQuery,
  onAddProject,
  onNewChatInCollection,
  onCreateCollection,
  onCloneRepository,
}: SidebarContentProps) {
  // Developer can list workspaces or project chats. Work/Chat keeps its own
  // collection-based sidebar independently of that preference.
  const { itemType } = useSidebarConfig();
  const showProjectChats = useAppSelector((state) => state.appSettings.developerSidebarView === "chats");

  return (
    <div
      className="scroll-bounce flex-1 overflow-y-auto noscrollbar px-3"
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
    >
      <div >
        {itemType === "chat" ? (
          <SidebarChatList
            searchQuery={searchQuery}
            onNewChatInCollection={onNewChatInCollection}
            onCreateCollection={onCreateCollection}
          />
        ) : showProjectChats ? (
          <DeveloperChatList workspaces={workspaces} isLoadingWorkspaces={isLoadingWorkspaces} gitStateByWorkspaceId={gitStateByWorkspaceId}
            searchQuery={searchQuery} onAddProject={onAddProject} pendingClones={pendingClones} onCancelClone={onCancelClone}
            onRetryClone={onRetryClone} onDismissClone={onDismissClone} />
        ) : (
          <WorkspacesList
            onCloneRepository={onCloneRepository}
            workspaces={workspaces}
            pendingClones={pendingClones}
            onCancelClone={onCancelClone}
            onRetryClone={onRetryClone}
            onDismissClone={onDismissClone}
            gitStateByWorkspaceId={gitStateByWorkspaceId}
            isLoading={isLoadingWorkspaces}
            searchQuery={searchQuery}
            onDeleteWorkspace={onDeleteWorkspace}
            onArchiveWorkspace={onArchiveWorkspace}
          />
        )}
      </div>
    </div>
  );
}
