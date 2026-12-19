import type { CSSProperties } from "react";
import { SidebarChatList } from "./chat-list";
import { DeveloperChatList } from "./developer-chat-list";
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
  searchQuery: string;
  onAddProject: () => void;
  onNewChatInCollection: (collectionId: string) => void;
  onCreateCollection: () => void;
}

export function SidebarContent({
  workspaces = EMPTY_WORKSPACES,
  pendingClones,
  onCancelClone,
  onRetryClone,
  onDismissClone,
  gitStateByWorkspaceId,
  isLoadingWorkspaces = false,
  searchQuery,
  onAddProject,
  onNewChatInCollection,
  onCreateCollection,
}: SidebarContentProps) {
  const { itemType } = useSidebarConfig();

  return (
    <div
      className="scroll-bounce flex-1 overflow-y-auto noscrollbar px-3"
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
    >
      <div>
        {itemType === "chat" ? (
          <SidebarChatList
            searchQuery={searchQuery}
            onNewChatInCollection={onNewChatInCollection}
            onCreateCollection={onCreateCollection}
          />
        ) : (
          <DeveloperChatList
            workspaces={workspaces}
            isLoadingWorkspaces={isLoadingWorkspaces}
            gitStateByWorkspaceId={gitStateByWorkspaceId}
            searchQuery={searchQuery}
            onAddProject={onAddProject}
            pendingClones={pendingClones}
            onCancelClone={onCancelClone}
            onRetryClone={onRetryClone}
            onDismissClone={onDismissClone}
          />
        )}
      </div>
    </div>
  );
}
