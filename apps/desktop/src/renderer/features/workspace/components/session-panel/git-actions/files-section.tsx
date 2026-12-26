import { ProjectFolder, ProjectFolderOpen } from "@/components/ui/icons";
import { useOverlayAnimation } from "@/hooks/use-overlay-lifecycle";
import { useGetWorkspaceQuery } from "@/lib/redux/api";
import { WorkspaceFileExplorer } from "../../workspace-file-explorer";
import { PanelCollapse, PanelItem } from "../panel-item";
import type { GitActionsPanel } from "./use-git-actions-panel";

export function FilesSection({ panel }: { panel: GitActionsPanel }) {
  const open = panel.isSectionOpen("files");
  const Folder = open ? ProjectFolderOpen : ProjectFolder;
  const { currentData: workspace } = useGetWorkspaceQuery(panel.workspaceId);
  // Load the tree on demand and keep it in place during PanelCollapse's exit.
  const { isVisible } = useOverlayAnimation(open, { immediate: true, exitMs: 300 });

  return (
    <>
      <PanelItem
        icon={<Folder className="size-4" />}
        label="Files"
        className="mt-0.5"
        expandable
        expanded={open}
        disabled={!workspace?.rootPath}
        onClick={() => panel.toggleSection("files")}
      />
      <PanelCollapse isOpen={open}>
        <div className="flex flex-col p-1.5" inert={!open} aria-hidden={!open}>
          {isVisible && workspace?.rootPath && (
            <WorkspaceFileExplorer
              rootPath={workspace.rootPath}
              listClassName="max-h-112 overscroll-auto"
            />
          )}
        </div>
      </PanelCollapse>
    </>
  );
}
