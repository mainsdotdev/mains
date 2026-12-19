import { useRef, useState } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import {
  useGetAccountQuery,
  useCreateCollectionMutation,
  type Workspace,
} from "@/lib/redux/api";
import { toast } from "@/components/ui";
import { useNewWorkspaceChat } from "@/features/workspace/hooks/use-new-workspace-chat";
import { useWorkspaceIntake } from "./use-workspace-intake";
import { useActiveSpace, useRememberMode } from "@/hooks/use-active-space";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  clearPendingRunId,
  openNewRunTab,
  setSelectedCollectionId,
} from "@/lib/redux/slices/workspaceSlice";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";

export type { PendingWorkspaceClone } from "./use-workspace-intake";

export type AddProjectView = "choose" | "clone" | "create";

/** Pull a human message out of an RTK/IPC rejection (string | {error} | Error). */
function getErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "error" in error &&
    typeof (error as { error: unknown }).error === "string"
  ) {
    return (error as { error: string }).error;
  }
  return fallback;
}

export function useSidebarActions(workspaces: readonly Workspace[], isLoadingWorkspaces: boolean) {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { activeSpace } = useActiveSpace();
  const rememberMode = useRememberMode();
  const { data: account } = useGetAccountQuery();
  const accountId = account?.id || "default";
  const backendId = useAppSelector((state) => state.backends.activeBackendId ?? "local");
  const routeWorkspaceId = useMatch(`${WORKSPACE_BASE_PATH}/:workspaceId`)?.params.workspaceId;
  const activeWorkspaceId = useAppSelector((state) => state.workspace.activeWorkspaceId);
  const lastWorkspaceId = useAppSelector((state) => state.workspace.lastWorkspaceByBackend[backendId]);
  const newWorkspaceChat = useNewWorkspaceChat();

  const [createCollection] = useCreateCollectionMutation();

  const [addProjectDialog, setAddProjectDialog] = useState<{
    id: number;
    view: AddProjectView;
    cloneUrl?: string;
  } | null>(null);
  const [isCreateCollectionModalOpen, setIsCreateCollectionModalOpen] =
    useState(false);
  const [isCreatingCollection, setIsCreatingCollection] = useState(false);

  const goToWorkspace = (workspaceId: string) => {
    navigate(`${WORKSPACE_BASE_PATH}/${workspaceId}`);
  };

  const intake = useWorkspaceIntake(accountId, backendId, goToWorkspace);
  const dialogGeneration = useRef(0);
  const { isAddingLocal, isCreatingProject, pendingClones } = intake;
  const handleAddProject = async () => {
    const dialog = dialogGeneration.current;
    const result = await intake.addFolder();
    if (!result?.current()) return;
    toast.success("Workspace added");
    if (dialog === dialogGeneration.current) { setAddProjectDialog(null); goToWorkspace(result.workspace.id); }
  };

  /** Code keeps its checkout. Work and Chat start standalone unless a collection was selected. */
  const handleNewChat = (collectionId?: string) => {
    if (activeSpace?.mode === "developer") {
      const currentId = routeWorkspaceId ?? activeWorkspaceId;
      const target = currentId
        ? workspaces.find((workspace) => workspace.id === currentId)
        : workspaces.find((workspace) => workspace.id === lastWorkspaceId && !workspace.isReplica && !workspace.isArchived)
          ?? workspaces.find((workspace) => !workspace.isReplica && !workspace.isArchived);
      if (target) newWorkspaceChat(target);
      else if (!isLoadingWorkspaces) handleOpenAddProjectModal();
      return;
    }
    if (activeSpace) rememberMode(activeSpace.mode);
    dispatch(clearPendingRunId());
    dispatch(setSelectedCollectionId(collectionId ?? null));
    navigate(WORKSPACE_BASE_PATH);
    dispatch(openNewRunTab());
  };

  const handleOpenCreateCollectionModal = () => {
    setIsCreateCollectionModalOpen(true);
  };

  const handleCloseCreateCollectionModal = () => {
    setIsCreateCollectionModalOpen(false);
  };

  const handleCreateCollection = async (draft: {
    name: string;
    icon: string | null;
  }) => {
    if (!activeSpace || activeSpace.mode === "developer") return;
    setIsCreatingCollection(true);
    try {
      const collection = await createCollection({
        accountId: account?.id || "default",
        name: draft.name,
        ...(draft.icon ? { icon: draft.icon } : {}),
      }).unwrap();
      setIsCreateCollectionModalOpen(false);
      handleNewChat(collection.id);
    } catch (error) {
      console.error("Failed to create collection:", error);
      toast.error(getErrorMessage(error, "Failed to create project"));
    } finally {
      setIsCreatingCollection(false);
    }
  };

  const handleCloneRepo = (url: string, targetPath: string) => { setAddProjectDialog(null); intake.clone(url, targetPath); };
  const handleCancelClone = intake.cancelClone;
  const handleRetryClone = intake.retry;
  const handleDismissClone = intake.dismiss;

  const handleAddProjectViewChange = (view: AddProjectView, cloneUrl?: string) => {
    const generation = ++dialogGeneration.current;
    setAddProjectDialog((current) => ({
      id: current && current.cloneUrl === cloneUrl ? current.id : generation,
      view,
      cloneUrl,
    }));
  };

  const handleOpenAddProjectModal = () => handleAddProjectViewChange("choose");
  const handleOpenCloneModal = () => handleAddProjectViewChange("clone");
  const handleOpenCloneFor = (url: string) => handleAddProjectViewChange("clone", url);
  const handleOpenCreateProjectModal = () => handleAddProjectViewChange("create");

  const handleCloseAddProjectModal = () => {
    dialogGeneration.current += 1;
    setAddProjectDialog(null);
  };

  const handleCreateProject = async (name: string, parentPath?: string) => {
    const dialog = dialogGeneration.current;
    const result = await intake.init(name, parentPath);
    if (!result?.current()) return;
    toast.success("Project created");
    if (dialog === dialogGeneration.current) { setAddProjectDialog(null); goToWorkspace(result.workspace.id); }
  };

  return {
    handleOpenAddProjectModal,
    handleAddProjectViewChange,
    handleCloseAddProjectModal,
    addProjectDialog,
    handleNewChat,
    handleAddProject,
    isAddingLocal,
    handleCloneRepo,
    handleOpenCloneModal,
    handleOpenCloneFor,
    pendingClones,
    handleCancelClone,
    handleRetryClone,
    handleDismissClone,
    handleCreateProject,
    handleOpenCreateProjectModal,
    isCreatingProject,
    handleCreateCollection,
    handleOpenCreateCollectionModal,
    handleCloseCreateCollectionModal,
    isCreateCollectionModalOpen,
    isCreatingCollection,
  };
}
