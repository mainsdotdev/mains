import { Text } from "@/components/ui";
import { Branch } from "@/components/ui/icons";
import { useListProjectsQuery, useListWorkspaceGitStatesQuery, useListWorkspacesQuery } from "@/lib/redux/api";

export const WORK_LOCATION = { value: "", label: "Work (no workspace)" };

export function useRoutineWorkspaces(accountId: string) {
  const { currentData: workspaces, isError } = useListWorkspacesQuery();
  const { currentData: projects } = useListProjectsQuery();
  const { currentData: gitStates } = useListWorkspaceGitStatesQuery();
  const branchByWorkspaceId = new Map(gitStates?.map(({ workspaceId, branch }) => [workspaceId, branch]));
  const options = (workspaces ?? []).filter(workspace => workspace.accountId === accountId && !workspace.isArchived && !workspace.isReplica).map(workspace => {
    const project = projects?.find(project => project.id === workspace.projectId && project.accountId === accountId);
    const branch = branchByWorkspaceId.get(workspace.id);
    if (!branch) {
      const label = project?.name && project.name !== workspace.name ? `${project.name} / ${workspace.name}` : workspace.name;
      return { value: workspace.id, label };
    }
    const name = project?.name || workspace.name;
    return {
      value: workspace.id,
      label: `${name} ${branch}`,
      labelContent: <span className="flex min-w-0 items-center gap-1.5">
        <Text as="span" size="inherit" tone="inherit" className="truncate">{name}</Text>{" "}
        <Branch aria-hidden="true" className="size-3.25 shrink-0 text-primary-500" />
        <Text as="span" size="inherit" tone="subtle" className="truncate">{branch}</Text>
      </span>,
    };
  });
  return { options, isError };
}
