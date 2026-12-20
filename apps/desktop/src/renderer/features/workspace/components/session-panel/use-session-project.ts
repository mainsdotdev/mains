import { useListProjectsQuery, useListWorkspaceGitStatesQuery, type Workspace } from "@/lib/redux/api";

export interface SessionProject {
  workspaceId: string;
  name: string;
  icon: string | null;
  branch: string | null;
}

/** A worktree has its own diff, but uses its parent project's name and icon. */
export function useSessionProject(workspace?: Pick<Workspace, "id" | "projectId" | "rootPath">): SessionProject | null {
  const { data: projects } = useListProjectsQuery(undefined, { skip: !workspace?.projectId });
  const { branch } = useListWorkspaceGitStatesQuery(undefined, {
    skip: !workspace,
    selectFromResult: ({ currentData }) => ({
      branch: currentData?.find(state => state.workspaceId === workspace?.id)?.branch ?? null,
    }),
  });
  if (!workspace) return null;
  const project = projects?.find(item => item.id === workspace.projectId);
  return {
    workspaceId: workspace.id,
    name: project?.name ?? workspace.rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? "Repository",
    icon: project?.icon ?? null,
    branch,
  };
}
