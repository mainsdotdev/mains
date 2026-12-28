import { useEffect, useMemo, useState } from "react";
import { useLocation, useMatch, useNavigate } from "react-router-dom";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import type { ChatSection } from "@mains/contracts/chat-sections";
import { ActionDropdown, Button, Text, toast } from "@/components/ui";
import { Option, Plus, Settings } from "@/components/ui/icons";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  chatSectionsApi, useCreateChatSectionMutation, useCreateWorkspaceFromSourceMutation, useDeleteChatSectionMutation,
  useGetAccountQuery, useListChatSectionsQuery, useListProjectsQuery, useRenameChatSectionMutation,
  useSetChatSectionMutation, type Project, type RecentRun, type Workspace, type WorkspaceGitState,
} from "@/lib/redux/api";
import { appEvents } from "@/lib/transport";
import { setWorkspaceListSourceVisible } from "@/lib/redux/slices/appSettingsSlice";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useChatActions } from "@/features/workspace/hooks/use-chat-actions";
import { useJumpToRun } from "@/features/workspace/hooks/use-jump-to-run";
import { useNewWorkspaceChat } from "@/features/workspace/hooks/use-new-workspace-chat";
import { isNewRunTab } from "@/features/workspace/lib/repo-utils";
import { getProviderVariantById } from "@/lib/provider-variants";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { extractErrorMessage } from "@/lib/extract-error-message";
import {
  SIDEBAR_LIST_CLASS,
  SIDEBAR_LIST_HEADER_CLASS,
  SIDEBAR_PROJECT_GROUPS_CLASS,
  SIDEBAR_PROJECT_ITEMS_CLASS,
  SIDEBAR_PROJECT_CHILD_ROW_CLASS,
} from "@/lib/sidebar-layout";
import { useBridgeStatus } from "@/features/bridge/hooks/use-bridge";
import { bridgeBackend } from "@/features/bridge/lib/backends";
import { useRecentChats } from "./use-recent-chats";
import { useWorkspaceOpenWith } from "./use-workspace-open-with";
import { groupDeveloperChats, matchesDeveloperWorkspace } from "./developer-chat-groups";
import { DeveloperChatSection } from "./developer-chat-section";
import { ChatSectionNameDialog } from "@/features/workspace/components/chat-section-name-dialog";
import { ChatItem, DRAFT_CHAT_TITLE, DraftChatItem, chatLabel } from "./chat-item";
import { ProjectIcon } from "./project-icon";
import { SIDEBAR_ACTION_ICON, SidebarGroupSection } from "./sidebar-group-section";
import { SourceFilterButton } from "./source-filter-menu";
import { useSidebarChatSources } from "./use-sidebar-chat-sources";
import PendingWorkspaceItem from "./pending-workspace-item";
import type { PendingWorkspaceClone } from "@/hooks/use-sidebar-actions";
import DeleteConfirmationModal from "./delete-confirmation-modal";

const PAGE_SIZE = 50;
const PROJECT_ROWS = 5;
type SectionAction = { kind: "create"; runId: string } | { kind: "rename" | "delete"; section: ChatSection };

export function DeveloperChatList({ workspaces, gitStateByWorkspaceId, searchQuery, pendingClones, isLoadingWorkspaces = false,
  onAddProject, onCancelClone, onRetryClone, onDismissClone }: {
  workspaces: Workspace[];
  isLoadingWorkspaces?: boolean;
  gitStateByWorkspaceId: ReadonlyMap<string, WorkspaceGitState>;
  searchQuery: string;
  onAddProject: () => void;
  pendingClones: PendingWorkspaceClone[];
  onCancelClone: (id: string) => void;
  onRetryClone: (id: string) => void;
  onDismissClone: (id: string) => void;
}) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const routeWorkspaceId = useMatch(`${WORKSPACE_BASE_PATH}/:workspaceId`)?.params.workspaceId;
  const jumpToRun = useJumpToRun();
  const newChat = useNewWorkspaceChat();
  const openWithFor = useWorkspaceOpenWith();
  const { activeSpace } = useActiveSpace();
  const { data: projects = [], isLoading: isLoadingProjects, error: projectsError, refetch: refetchProjects } = useListProjectsQuery();
  const { data: account } = useGetAccountQuery();
  const [createWorkspaceFromSource, { isLoading: creatingWorktree }] = useCreateWorkspaceFromSourceMutation();
  const [menuProject, setMenuProject] = useState<Project | null>(null);
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [shownByProject, setShownByProject] = useState<Record<string, number>>({});
  const { data: chats, isLoading, isFetching, error, refetch } = useRecentChats({ limit });
  const { data: bridgeStatus } = useBridgeStatus();
  const { renameChat, archiveChat, deleteChat, toggleChatPin } = useChatActions();
  const [deleteTarget, setDeleteTarget] = useState<RecentRun | null>(null);
  const [deleting, setDeleting] = useState(false);
  const activeTab = useAppSelector((state) => state.workspace.activeTab);
  const activeWorkspaceId = useAppSelector((state) => state.workspace.activeWorkspaceId);
  const pendingRunId = useAppSelector((state) => state.workspace.pendingRunId);
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const { sources, canFilterBySource } = useSidebarChatSources("workspaceListSources");
  const accountId = account?.id ?? "";
  const providerId = activeSpace?.providerId ?? "";
  const sectionScope = JSON.stringify([backendId, accountId]);
  const [sectionDialog, setSectionDialog] = useState<{ scope: string; action: SectionAction } | null>(null);
  const sectionAction = sectionDialog?.scope === sectionScope ? sectionDialog.action : null;
  const { currentData: sections, error: sectionsError, refetch: refetchSections } = useListChatSectionsQuery(accountId,
    { skip: !accountId || !sources.local, refetchOnMountOrArgChange: true });
  const [createSection] = useCreateChatSectionMutation();
  const [renameSection] = useRenameChatSectionMutation();
  const [deleteSection, { isLoading: isDeletingSection }] = useDeleteChatSectionMutation();
  const [setChatSection] = useSetChatSectionMutation();
  const sectionIds = useMemo(() => new Set(sections?.map((section) => section.id)), [sections]);
  const workspaceMap = useMemo(() => new Map(workspaces.map((workspace) => [workspace.id, workspace])), [workspaces]);
  const query = searchQuery.trim().toLocaleLowerCase();
  const draftWorkspace = sources.local && !pendingRunId && isNewRunTab(activeTab) && activeWorkspaceId &&
    (location.pathname === WORKSPACE_BASE_PATH || routeWorkspaceId === activeWorkspaceId)
    ? workspaceMap.get(activeWorkspaceId) : undefined;
  const draftProject = draftWorkspace?.projectId
    ? projects.find((project) => project.id === draftWorkspace.projectId && !project.isArchived) : undefined;
  const showDraft = !!draftWorkspace && !draftWorkspace.isReplica && !draftWorkspace.isArchived &&
    (DRAFT_CHAT_TITLE.toLocaleLowerCase().includes(query) || matchesDeveloperWorkspace(query, draftWorkspace, draftProject?.name, gitStateByWorkspaceId));
  const draftProjectId = showDraft ? draftProject?.id : undefined;
  const draftInRecents = showDraft && !draftProjectId;
  const placement = useMemo(() => groupDeveloperChats(chats ?? [], projects, workspaces,
    gitStateByWorkspaceId, sources, searchQuery, sectionIds, draftProjectId),
    [chats, projects, workspaces, gitStateByWorkspaceId, sources, searchQuery, sectionIds, draftProjectId]);
  const recentById = useMemo(() => new Map(chats?.map((chat) => [chat.id, chat])), [chats]);
  const ownedWorkspaceIds = useMemo(() => new Set(workspaces.filter((workspace) => !workspace.isReplica && !workspace.isArchived)
    .map((workspace) => workspace.id)), [workspaces]);
  const matchingWorkspaceIds = useMemo(() => {
    if (!query) return undefined;
    const projectNames = new Map(projects.filter((project) => !project.isArchived).map((project) => [project.id, project.name]));
    return workspaces.filter((workspace) => ownedWorkspaceIds.has(workspace.id) && matchesDeveloperWorkspace(
      query, workspace, projectNames.get(workspace.projectId ?? ""), gitStateByWorkspaceId,
    )).map((workspace) => workspace.id);
  }, [query, projects, workspaces, gitStateByWorkspaceId, ownedWorkspaceIds]);
  const loading = isLoading || isLoadingProjects || isLoadingWorkspaces;

  useEffect(() => appEvents.runs.onChatSectionsChanged(({ accountId: changedAccountId }) => {
    if (changedAccountId === accountId) dispatch(chatSectionsApi.util.invalidateTags(["ChatSections", "RunsRecent"]));
  }), [accountId, dispatch]);

  const openSectionAction = (action: SectionAction) => setSectionDialog({ scope: sectionScope, action });
  const closeSectionAction = () => setSectionDialog((current) => current === sectionDialog ? null : current);
  const moveChatToSection = (runId: string, sectionId: string | null) => {
    void setChatSection({ accountId, runId, sectionId }).unwrap().catch((error) => {
      toast.error(extractErrorMessage(error, "Could not update chat section"));
    });
  };

  const createWorktree = async (project: Project) => {
    try {
      const workspace = await createWorkspaceFromSource({
        accountId: account?.id || "default",
        source: { kind: "worktree", projectId: project.id },
      }).unwrap();
      toast.success("Worktree created");
      navigate(`/code/${workspace.id}`);
    } catch (error) {
      toast.error(extractErrorMessage(error, "Failed to create worktree"));
    }
  };

  const renderChat = (run: RecentRun, inProject = false) => {
    const workspace = run.workspaceId ? workspaceMap.get(run.workspaceId) : undefined;
    const owned = workspace && ownedWorkspaceIds.has(workspace.id) && !run.isReplica;
    const gitState = workspace && gitStateByWorkspaceId.get(workspace.id);
    const branch = workspace?.isReplica ? workspace.metadata?.lastBranch ?? null : gitState?.branch ?? null;
    return <ChatItem key={run.id} run={run} inProject={inProject} variant={getProviderVariantById(run.providerId)?.variant ?? "null"}
      workspaceContext={workspace ? { branch,
        isWorktree: workspace.metadata?.worktree?.enabled === true,
        openWith: owned && gitState?.pathExists !== false ? openWithFor(workspace.rootPath) : undefined,
      } : undefined}
      device={run.isReplica ? bridgeBackend(bridgeStatus, run.ownerBackendId) : undefined}
      isActive={location.pathname.startsWith("/code") && activeTab === run.id}
      onSelect={() => void jumpToRun(run)} onRename={(title) => void renameChat(run, title)}
      onArchive={() => void archiveChat(run)} onDelete={() => setDeleteTarget(run)}
      isPinned={run.pinnedAt != null} onTogglePin={() => void toggleChatPin(run)}
      sectionActions={sections && owned ? {
        sections,
        onCreate: () => openSectionAction({ kind: "create", runId: run.id }),
        onMove: (sectionId) => moveChatToSection(run.id, sectionId),
      } : undefined}
      collections={[]} onMove={() => {}} />;
  };
  const focusDraft = () => navigate(location, { replace: true, state: location.state });

  return <div className={SIDEBAR_LIST_CLASS}>
    {!loading && placement.pinned.length > 0 && (
      <div className="mb-2">
        <SidebarGroupSection groupKey="code-chats-pinned" label="Pinned" labelWeight="medium"
          labelTint="text-primary-500" count={placement.pinned.length}>
          <div className={SIDEBAR_PROJECT_ITEMS_CLASS}>{placement.pinned.map((run) => renderChat(run))}</div>
        </SidebarGroupSection>
      </div>
    )}
    {!loading && sources.local && !!sections?.length && (
      <div className="mb-2 flex flex-col gap-2 empty:hidden">
        {sections.map((section) => <DeveloperChatSection key={section.id} section={section}
          query={{ accountId, search: query || undefined, matchingWorkspaceIds }}
          recentById={recentById} workspaceIds={ownedWorkspaceIds} renderChat={(run) => renderChat(run)}
          onRename={() => openSectionAction({ kind: "rename", section })}
          onDelete={() => openSectionAction({ kind: "delete", section })} />)}
      </div>
    )}
    <div className={SIDEBAR_LIST_HEADER_CLASS}>
      <Text as="span" size="s" tone="faint" weight="medium" className="text-primary-500">Projects</Text>
      <div className="flex items-center gap-1">
        <Button variant="icon" tooltip="Add project" aria-label="Add project" aria-haspopup="dialog" onClick={onAddProject}>
          <Plus className="size-3" aria-hidden="true" />
        </Button>
        {canFilterBySource && <div className="-mr-1">
          <SourceFilterButton
            sources={sources} onSourceVisibleChange={(source, visible) => dispatch(setWorkspaceListSourceVisible({ source, visible }))} />
        </div>}
      </div>
    </div>
    {sources.local && pendingClones.map((clone) => <PendingWorkspaceItem key={clone.id} clone={clone}
      onCancel={() => onCancelClone(clone.id)} onRetry={() => onRetryClone(clone.id)} onDismiss={() => onDismissClone(clone.id)} />)}
    {!!(error || projectsError) && <div role="alert" className="px-2 text-xs text-primary-500">
      Could not load chats. <Button onClick={() => { void refetch(); void refetchProjects(); }} className="underline">Retry</Button>
    </div>}
    {!!sectionsError && !extractErrorMessage(sectionsError).includes("No handler registered") && <div role="alert" className="px-2 text-xs text-primary-500">
      Could not load sections. <Button onClick={() => void refetchSections()} className="underline">Retry</Button>
    </div>}
    {loading && <Text size="xs" tone="subtle" className="px-2 py-3">Loading chats…</Text>}
    {!loading && <>
    <div className={SIDEBAR_PROJECT_GROUPS_CLASS}>{placement.groups.map(({ project, workspaces: groupWorkspaces, chats: projectChats }) => {
      const own = groupWorkspaces.filter((workspace) => !workspace.isReplica && !workspace.isArchived);
      const target = own.find((workspace) => workspace.id === activeWorkspaceId)
        ?? own.find((workspace) => !workspace.metadata?.worktree?.enabled) ?? own[0];
      const shown = searchQuery.trim() ? projectChats.length : shownByProject[project.id] ?? PROJECT_ROWS;
      const hasDraft = project.id === draftProjectId;
      return <SidebarGroupSection key={project.id} groupKey={`code-chats-project-${project.id}`} label={project.name}
        revealKey={hasDraft ? location.key : undefined}
        labelWeight="medium"
        count={projectChats.length + Number(hasDraft)} icon={(expanded) => <ProjectIcon projectName={project.name} icon={project.icon} expanded={expanded} />}
        action={target && providerId !== LEGACY_COPILOT_PROVIDER_ID ? { label: `New chat in ${project.name}`, onClick: () => newChat(target) } : undefined}
        secondaryAction={!project.isReplica ? {
          label: "Project options",
          icon: <Option className={SIDEBAR_ACTION_ICON} />,
          menuOpen: menuProject?.id === project.id,
          onClick: (event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenuPosition({ x: rect.right, y: rect.bottom + 4 });
            setMenuProject((current) => current?.id === project.id ? null : project);
          },
        } : undefined}>
        <div className={SIDEBAR_PROJECT_ITEMS_CLASS}>
          {hasDraft && <DraftChatItem inProject providerId={providerId} onSelect={focusDraft} />}
          {projectChats.slice(0, shown).map((run) => renderChat(run, true))}
          {!projectChats.length && !hasDraft && <div className={`flex items-center ${SIDEBAR_PROJECT_CHILD_ROW_CLASS}`}><Text as="span" size="xs" tone="faint">No chats</Text></div>}
          {projectChats.length > shown && <Button onClick={() => setShownByProject((previous) => ({ ...previous,
            [project.id]: shown + PROJECT_ROWS }))} className={`${SIDEBAR_PROJECT_CHILD_ROW_CLASS} block w-full text-left text-s  text-primary-500`}>Show more</Button>}
        </div>
      </SidebarGroupSection>;
    })}</div>
    {(draftInRecents || placement.recents.length > 0) && <SidebarGroupSection groupKey="code-chats-recents" label="Recents" labelWeight="medium"
      revealKey={draftInRecents ? location.key : undefined} labelTint="text-primary-700 dark:text-primary-300" count={placement.recents.length + Number(draftInRecents)}>
      <div className={`${SIDEBAR_PROJECT_ITEMS_CLASS} mt-2`}>
        {draftInRecents && <DraftChatItem providerId={providerId} onSelect={focusDraft} />}
        {placement.recents.map((run) => renderChat(run))}
      </div>
    </SidebarGroupSection>}
    {!error && !projectsError && !(sources.local && pendingClones.length) &&
      !placement.groups.length && !draftInRecents && !placement.recents.length && !placement.pinned.length && !sections?.length &&
      <Text size="xs" tone="subtle" className="px-2 py-3">{searchQuery.trim() ? "No matching chats" : "No projects yet"}</Text>}
    </>}
    {chats && chats.length >= limit && <Button disabled={isFetching} onClick={() => setLimit((value) => value + PAGE_SIZE)}
      className="px-2 py-1 text-left text-xs text-primary-500">{isFetching ? "Loading…" : "Load older chats"}</Button>}
    {menuProject && <ActionDropdown key={menuProject.id} label="Project actions" position={menuPosition}
      origin="top-left" aboveBrowser onClose={() => setMenuProject(null)} items={[
        { label: "Project settings", symbol: "gearshape", icon: <Settings className="size-3.5" />,
          onSelect: () => navigate(`/settings?section=projects&kind=code&id=${menuProject.id}`) },
        { label: "New worktree", symbol: "plus", icon: <Plus className="size-3.5" />,
          disabled: creatingWorktree, onSelect: () => void createWorktree(menuProject) },
      ]} />}
    {sectionAction?.kind === "create" && <ChatSectionNameDialog key={sectionAction.runId}
      onClose={closeSectionAction} onSave={(name) => createSection({ accountId, runId: sectionAction.runId, name }).unwrap()} />}
    {sectionAction?.kind === "rename" && <ChatSectionNameDialog key={sectionAction.section.id}
      initialName={sectionAction.section.name} onClose={closeSectionAction}
      onSave={(name) => renameSection({ accountId, sectionId: sectionAction.section.id, name }).unwrap()} />}
    {sectionAction?.kind === "delete" && <DeleteConfirmationModal isOpen isDeleting={isDeletingSection}
      title={"Delete " + sectionAction.section.name + "?"} description="Chats in this section return to their usual sidebar groups."
      onCancel={() => { if (!isDeletingSection) closeSectionAction(); }} onConfirm={() => {
        void deleteSection({ accountId, sectionId: sectionAction.section.id }).unwrap().then(closeSectionAction).catch((error) => {
          toast.error(extractErrorMessage(error, "Could not delete section"));
        });
      }} />}
    <DeleteConfirmationModal isOpen={!!deleteTarget} isDeleting={deleting}
      title={`Delete ${deleteTarget ? chatLabel(deleteTarget) : "chat"}?`}
      description="This permanently deletes the chat and its messages. Archive keeps it recoverable."
      onCancel={() => setDeleteTarget(null)} onConfirm={() => {
        if (!deleteTarget) return;
        setDeleting(true);
        void deleteChat(deleteTarget).then(() => setDeleteTarget(null)).catch(() => {}).finally(() => setDeleting(false));
      }} />
  </div>;
}
