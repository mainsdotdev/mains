import { useId } from "react";
import { ProjectIcon } from "@/components/layout/sidebar/project-icon";
import { Button, Text } from "@/components/ui";
import { Close, Menu } from "@/components/ui/icons";
import { DIFF_ADDED_TEXT, DIFF_REMOVED_TEXT } from "@/features/workspace/lib/severity";
import { cn } from "@/lib/cn";
import { useGetLatestWorkspaceDiffSummaryQuery, useResyncWorkspaceDiffMutation } from "@/lib/redux/api";
import { useAppDispatch } from "@/lib/redux/hooks";
import { setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import type { SessionProject } from "./use-session-project";

function WorkspaceDiffCounts({ workspaceId, open }: { workspaceId: string; open: boolean }) {
  const { currentData } = useGetLatestWorkspaceDiffSummaryQuery(workspaceId);
  const stat = currentData?.stats?.shortstat;
  const added = Number(stat?.match(/(\d+) insertion/)?.[1] ?? 0);
  const removed = Number(stat?.match(/(\d+) deletion/)?.[1] ?? 0);

  // Keep the chip's intrinsic width through both transitions. The expanded
  // panel already displays the live totals in its Changes row.
  return (
    <Text
      as="span"
      size="xxs"
      weight="medium"
      aria-hidden={open}
      className={cn(
        "flex shrink-0 gap-1 font-mono tabular-nums transition-opacity duration-100 motion-reduce:transition-none",
        open ? "opacity-0" : "delay-100",
      )}
    >
      <span className={cn(DIFF_ADDED_TEXT, !added && "opacity-40")}>+{added.toLocaleString("en-US")}</span>
      <span className={cn(DIFF_REMOVED_TEXT, !removed && "opacity-40")}>-{removed.toLocaleString("en-US")}</span>
    </Text>
  );
}

/** The same button becomes the panel's title row, keeping focus through the resize. */
export function SessionPanelTrigger({
  open,
  showSessionDetails,
  hasRunningServers,
  project,
}: {
  open: boolean;
  showSessionDetails: boolean;
  hasRunningServers: boolean;
  project: SessionProject | null;
}) {
  const description = useId();
  const dispatch = useAppDispatch();
  const [resyncWorkspaceDiff] = useResyncWorkspaceDiffMutation();
  const label = `${open ? "Close" : "Open"} ${showSessionDetails ? "session details" : "running servers"}`;
  const showServers = !open && hasRunningServers;

  return (
    <Button
      variant="bare"
      onClick={() => {
        dispatch(setSessionPanelOpen(!open));
        if (!open && project) resyncWorkspaceDiff(project.workspaceId);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          dispatch(setSessionPanelOpen(false));
        }
      }}
      aria-expanded={open}
      aria-label={label}
      aria-describedby={project ? description : undefined}
      tooltip={project ? `${project.name} · ${label}` : label}
      tooltipPosition="bottom-left"
      className={cn(
        "relative flex h-8 shrink-0 items-center gap-1.5 rounded-2xl text-primary-700 hover:bg-primary-950/5 dark:text-primary-200 dark:hover:bg-primary/5",
        project ? "px-3" : "px-2",
      )}
    >
      {project ? (
        <span id={description} className="contents">
          <span className="relative flex shrink-0 items-center">
            <ProjectIcon icon={project.icon} projectName={project.name} expanded={open} />
            {showServers && <span aria-label="Running servers" role="img" className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-success" />}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5">
            <Text as="span" size="s" weight="medium" tone="inherit" className="max-w-36 truncate">
              {project.name}
            </Text>
            <WorkspaceDiffCounts workspaceId={project.workspaceId} open={open} />
          </span>
        </span>
      ) : (
        <Menu className={showServers ? "size-4 text-success" : "size-4"} fill={open ? "currentColor" : "none"} />
      )}
      <Close
        aria-hidden
        className={cn(
          "absolute right-3 size-4 text-primary-500 transition-opacity duration-100 motion-reduce:transition-none",
          open ? "opacity-100 delay-100" : "opacity-0",
        )}
      />
    </Button>
  );
}
