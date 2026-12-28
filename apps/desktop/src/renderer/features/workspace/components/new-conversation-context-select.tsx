import { useRef, useState } from "react";
import type { ChatWorktreeSource } from "@mains/contracts/workspace-intake";
import { ChatWorktreeSelect } from "./chat-worktree-select";
import { Button, DropdownMenu, DropdownMenuItem, Input, Text } from "@/components/ui";
import { ArrowUp, Plus, ProjectFolder, Search } from "@/components/ui/icons";
import { ProjectIcon } from "@/components/layout/sidebar/project-icon";
import { useModeConfig } from "@/hooks/use-mode-config";
import { cn } from "@/lib/cn";
import {
  useGetAccountQuery,
  useListCollectionsQuery,
  useListProjectsQuery,
  useListWorkspacesQuery,
  useListWorkspaceGitStatesQuery,
  type Collection,
  type Workspace,
} from "@/lib/redux/api";
import type { NewConversationContext } from "../lib/ui-context";
import { requestCommandMenuQuickAction } from "@/features/command-menu/command-menu-bridge";

type Picker = "context" | "worktree";

/** Project and branch as the session panel shows them: `mains/dev`, the branch faint. */
function WorkspaceName({ projectName, branch, emphasized = false }: {
  projectName: string;
  branch: string | null;
  emphasized?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-baseline">
      <Text as="span" size="inherit" tone="inherit" weight={emphasized ? "medium" : undefined}
        className={cn("truncate", branch && "max-w-36 shrink-0", emphasized && "text-primary-700 dark:text-primary-200")}>
        {projectName}
      </Text>
      {branch && <Text as="span" size="inherit" tone="faint" className="min-w-0 truncate">/{branch}</Text>}
    </span>
  );
}

export function NewConversationContextSelect({
  workspace,
  project,
  onChange,
  chatWorktree,
  onWorktreeChange,
  disabled = false,
}: {
  workspace: Pick<Workspace, "id" | "name" | "projectId"> | null;
  project?: Pick<Collection, "id" | "name" | "icon">;
  onChange: (selection: NewConversationContext) => void;
  chatWorktree?: ChatWorktreeSource;
  onWorktreeChange?: (source: ChatWorktreeSource | null) => void;
  disabled?: boolean;
}) {
  const { mode } = useModeConfig();
  const isDeveloper = mode === "developer";
  const searchLabel = isDeveloper ? "Search workspaces" : "Search projects";
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<{ picker: Picker; x: number; y: number; anchorTop: number } | null>(null);
  const contextOpen = menu?.picker === "context" && !disabled;
  const { data: account } = useGetAccountQuery();
  const { data: collections = [], isLoading: loadingCollections } = useListCollectionsQuery(
    { accountId: account?.id ?? "" },
    { skip: isDeveloper || !account },
  );
  const { data: projects = [] } = useListProjectsQuery(undefined, { skip: !isDeveloper });
  const { data: workspaces = [], isLoading: loadingWorkspaces } = useListWorkspacesQuery(undefined, { skip: !isDeveloper });
  const { data: gitStates = [] } = useListWorkspaceGitStatesQuery(undefined, { skip: !isDeveloper });
  const projectById = new Map(projects.map((item) => [item.id, item]));
  const gitStateById = new Map(gitStates.map((item) => [item.workspaceId, item]));
  const checkout = workspace && gitStateById.get(workspace.id);
  const workspaceProject = workspace?.projectId ? projectById.get(workspace.projectId) : undefined;
  const workspaceParts = (item: Pick<Workspace, "id" | "name" | "projectId">) => {
    const projectName = (item.projectId ? projectById.get(item.projectId)?.name : undefined) ?? item.name;
    const branch = gitStateById.get(item.id)?.branch ?? item.name;
    return { projectName, branch: branch !== projectName ? branch : null };
  };
  const workspaceLabel = (item: Pick<Workspace, "id" | "name" | "projectId">) => {
    const { projectName, branch } = workspaceParts(item);
    return branch ? `${projectName} / ${branch}` : projectName;
  };
  const label = isDeveloper
    ? workspace ? workspaceLabel(workspace) : "No workspace"
    : project?.name ?? "No project";
  const selectedProject = isDeveloper ? workspaceProject : project;
  const query = search.trim().toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(query);
  const choices = isDeveloper ? workspaces.filter((item) => !item.isArchived && matches(workspaceLabel(item))) : [];
  const projectChoices = collections.filter((item) => !item.isArchived && matches(item.name));
  const showNoProject = !isDeveloper && matches("No project");

  const open = (picker: Picker, trigger: HTMLButtonElement) => {
    trigger.focus();
    setSearch("");
    const rect = trigger.getBoundingClientRect();
    setMenu({ picker, x: rect.left, y: rect.bottom + 8, anchorTop: rect.top - 8 });
  };
  const close = () => setMenu(null);
  const select = (selection: NewConversationContext) => {
    close();
    onChange(selection);
  };

  return (
    <>
      <Button
        variant="ghost"
        disabled={disabled}
        aria-label={`${isDeveloper ? "Workspace" : "Project"}: ${label}`}
        aria-haspopup="menu"
        aria-expanded={contextOpen}
        className="flex max-w-full items-center gap-1.5 rounded-[14px] px-2.5 py-1 text-xs glass-card not-dark:[--glass-fill:var(--glass-fill-surface)]"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => contextOpen ? close() : open("context", event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            open("context", event.currentTarget);
          }
        }}
      >
        <span className="shrink-0 text-primary-500" aria-hidden="true">
          {selectedProject ? <ProjectIcon icon={selectedProject.icon} projectName={selectedProject.name} /> : <ProjectFolder className="size-3.5 " />}
        </span>
        {isDeveloper && workspace
          ? <WorkspaceName {...workspaceParts(workspace)} emphasized />
          : <span className="min-w-0 truncate">{label}</span>}
        <ArrowUp aria-hidden="true" className="size-3.5 shrink-0 text-primary-500 rotate-180" />
      </Button>
      {isDeveloper && workspace?.projectId && onWorktreeChange && (
        <ChatWorktreeSelect
          position={menu?.picker === "worktree" && !disabled ? menu : null}
          onOpen={(trigger) => open("worktree", trigger)}
          onClose={close}
          workspaceId={workspace.id}
          projectId={workspace.projectId}
          branch={checkout?.pathExists ? checkout.branch : null}
          value={chatWorktree}
          waitForSetup={!!workspaceProject?.setupScript && workspaceProject.waitForSetup}
          disabled={disabled}
          onChange={onWorktreeChange}
        />
      )}
      <DropdownMenu
        isOpen={contextOpen}
        position={menu ?? { x: 0, y: 0 }}
        onClose={close}
        aria-label={isDeveloper ? "Select workspace" : "Select project"}
        openUpward
        origin="bottom-left"
        initialFocus="selected"
        initialFocusRef={searchRef}
        minWidth={240}
        className="w-72 max-w-[calc(100vw-1rem)]"
      >
        <div className="mb-1 flex items-center gap-2 rounded-lg bg-primary-100 px-2 py-0.5 dark:bg-primary-950">
          <Search aria-hidden="true" className="size-4 shrink-0 text-primary-500" />
          <Input
            ref={searchRef}
            variant="bare"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={searchLabel}
            placeholder={searchLabel}
            className="w-full py-1 text-s"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              listRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.click();
            }}
          />
        </div>
        <div ref={listRef} style={{ maxHeight: Math.min(288, Math.max(32, (menu?.anchorTop ?? 0) - 120)) }} className="overflow-y-auto noscrollbar space-y-0.5">
          {isDeveloper ? (
            <>
              {choices.map((item) => {
                const groupProject = item.projectId ? projectById.get(item.projectId) : undefined;
                return (
                  <DropdownMenuItem key={item.id} selected={item.id === workspace?.id}
                    indicator="none" className="px-2.5 py-1.5 gap-2"
                    disabled={gitStateById.get(item.id)?.pathExists === false}
                    onClick={() => select({ workspaceId: item.id })}>
                    <span aria-hidden="true" className="shrink-0"><ProjectIcon icon={groupProject?.icon ?? null} projectName={groupProject?.name ?? item.name} /></span>
                    <WorkspaceName {...workspaceParts(item)} />
                  </DropdownMenuItem>
                );
              })}
              {choices.length === 0 && <Text size="xs" tone="muted" className="px-1.5 py-2.5">{loadingWorkspaces ? "Loading workspaces…" : query ? "No matching workspaces or branches" : "No workspaces yet"}</Text>}
            </>
          ) : (
            <>
              {showNoProject && <DropdownMenuItem selected={!project} indicator="none" className="px-2.5 py-1.5 gap-2" onClick={() => select({ collectionId: null })}>
                <ProjectFolder aria-hidden="true" className="size-4 shrink-0 " />
                No project
              </DropdownMenuItem>}
              {projectChoices.map((item) => (
                <DropdownMenuItem key={item.id} selected={item.id === project?.id} indicator="none" className="px-2.5 py-1.5 gap-2" onClick={() => select({ collectionId: item.id })}>
                  <span aria-hidden="true" className="shrink-0"><ProjectIcon icon={item.icon} projectName={item.name} /></span>
                  <span className="min-w-0 truncate">{item.name}</span>
                </DropdownMenuItem>
              ))}
              {loadingCollections && <Text size="xs" tone="muted" className="px-2 py-3">Loading projects…</Text>}
              {!loadingCollections && !showNoProject && projectChoices.length === 0 && <Text size="xs" tone="muted" className="px-2 py-3">No matching projects</Text>}
            </>
          )}
        </div>
        <div className="mt-1 border-t border-primary-200 pt-1 dark:border-primary-800">
          <DropdownMenuItem className="px-2.5 py-1.5 gap-2" onClick={() => {
            close();
            requestCommandMenuQuickAction(isDeveloper ? "open-add-project" : "create-collection-project");
          }}>
            <Plus aria-hidden="true" className="size-4 shrink-0" />
            New project
          </DropdownMenuItem>
        </div>
      </DropdownMenu>
    </>
  );
}
