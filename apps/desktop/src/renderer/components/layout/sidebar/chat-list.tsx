import {
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  SortableItem,
  SortableList,
  Text,
  toast,
} from "@/components/ui";
import { Option, Plus, Settings, Trash } from "@/components/ui/icons";
import { setChatListSourceVisible } from "@/lib/redux/slices/appSettingsSlice";
import { SourceFilterButton } from "./source-filter-menu";
import { useSidebarChatSources } from "./use-sidebar-chat-sources";
import { useBridgeStatus } from "@/features/bridge/hooks/use-bridge";
import { bridgeBackend } from "@/features/bridge/lib/backends";
import {
  useGetAccountQuery,
  useListCollectionsQuery,
  useRemoveCollectionMutation,
  useReorderCollectionsMutation,
  type Collection,
  type RecentRun,
} from "@/lib/redux/api";
import { useJumpToRun } from "@/features/workspace/hooks/use-jump-to-run";
import { isNewRunTab } from "@/features/workspace/lib/repo-utils";
import { updateAtlasPageChat } from "@/lib/redux/slices/atlasSlice";
import { getProviderVariantById } from "@/lib/provider-variants";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { SIDEBAR_PROJECT_CHILD_ROW_CLASS } from "@/lib/sidebar-layout";
import { useChatActions } from "@/features/workspace/hooks/use-chat-actions";
import { SidebarGroupSection } from "./sidebar-group-section";
import { ChatItem, DRAFT_CHAT_TITLE, DraftChatItem, chatLabel } from "./chat-item";
import { ProjectIcon } from "./project-icon";
import { useRecentChats } from "./use-recent-chats";
import { CollectionSettingsModal } from "./collection-settings-modal";
import DeleteConfirmationModal from "./delete-confirmation-modal";
import { placeChats } from "./chat-placement";

/** How many rows the flat Recents section shows. */
const RECENTS_LIMIT = 20;

interface SidebarChatListProps {
  searchQuery: string;
  onNewChatInCollection: (collectionId: string) => void;
  onCreateCollection: () => void;
}

/**
 * The chat shell's sidebar list (work/chat modes): Projects — collapsible,
 * chats inside — over a flat Recents section, ChatGPT-style. Chats are runs
 * of the active account and mode. Collection membership groups them;
 * standalone runs remain available in Recents.
 */
export function SidebarChatList({
  searchQuery,
  onNewChatInCollection,
  onCreateCollection,
}: SidebarChatListProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { activeSpace } = useActiveSpace();
  const handleSelectChat = useJumpToRun();
  const { data: account } = useGetAccountQuery();
  const { renameChat, toggleChatPin, moveChat, archiveChat, deleteChat } =
    useChatActions();
  const [removeCollection] = useRemoveCollectionMutation();
  const [reorderCollections, { isLoading: isReorderingCollections }] =
    useReorderCollectionsMutation();
  const [settingsCollection, setSettingsCollection] =
    useState<Collection | null>(null);
  // One row's ⋯ menu at a time, plus the two dialogs it can open. Anchored to
  // the button it was opened from, like the chat row's own menu.
  const [menuCollection, setMenuCollection] = useState<Collection | null>(null);
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });
  const [deleteTarget, setDeleteTarget] = useState<Collection | null>(null);
  const [isDeletingCollection, setIsDeletingCollection] = useState(false);
  // Archiving is reversible and fires straight from the menu; deleting is not,
  // so it parks the run here until the confirmation comes back.
  const [deleteRunTarget, setDeleteRunTarget] = useState<RecentRun | null>(null);
  const [isDeletingRun, setIsDeletingRun] = useState(false);

  const activeTab = useAppSelector((state) => state.workspace.activeTab);
  const pendingRunId = useAppSelector((state) => state.workspace.pendingRunId);
  const selectedCollectionId = useAppSelector((state) => state.workspace.selectedCollectionId);
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const { data: recentRuns, isLoading } = useRecentChats();
  const { data: bridgeStatus } = useBridgeStatus();
  const { data: collections } = useListCollectionsQuery(
    { accountId: account?.id ?? "" },
    { skip: !account },
  );

  const { sources, canFilterBySource } = useSidebarChatSources("chatListSources");
  const setSourceVisible = (source: "local" | "bridge", visible: boolean) =>
    dispatch(setChatListSourceVisible({ source, visible }));

  const query = searchQuery.trim().toLowerCase();
  const showDraft = sources.local && location.pathname === WORKSPACE_BASE_PATH &&
    !pendingRunId && isNewRunTab(activeTab);
  const draftCollectionId = showDraft && selectedCollectionId &&
    (!collections || collections.some((collection) => collection.id === selectedCollectionId && !collection.isArchived))
    ? selectedCollectionId : null;
  const draftMatchesQuery = showDraft && DRAFT_CHAT_TITLE.toLowerCase().includes(query);
  const draftInRecents = draftMatchesQuery && !draftCollectionId;
  const focusDraft = () => navigate(location, { replace: true, state: location.state });
  // Other devices' chats sit with this device's own: in their project when it
  // exists here, otherwise in Recents. Their device badge marks them read-only.
  const runs = useMemo(() => {
    const all = (recentRuns ?? []).filter((run) =>
      run.isReplica ? sources.bridge : sources.local,
    );
    if (!query) return all;
    return all.filter((run) => chatLabel(run).toLowerCase().includes(query));
  }, [recentRuns, query, sources.bridge, sources.local]);
  const knownCollectionIds = useMemo(() => new Set((collections ?? []).map((collection) => collection.id)), [collections]);
  // A pinned chat is lifted out of wherever it would otherwise sit and rendered
  // once, at the top; project chats render inside their collection group, and
  // Recents is the flat home for the rest. A run never appears in two places.
  // Unpinning drops a chat straight back into its project.
  const { pinned: pinnedRuns, standalone: standaloneRuns, byCollection: runsByCollection } = useMemo(
    () => placeChats(runs, knownCollectionIds), [runs, knownCollectionIds]);

  const collectionRows = useMemo(() => {
    const rows = (collections ?? []).filter((collection) => !collection.isArchived);
    // While searching, only Collections with matching chats (or a matching name)
    // stay visible.
    const filtered = query
      ? rows.filter(
          (collection) =>
            collection.name.toLowerCase().includes(query) ||
            (draftMatchesQuery && collection.id === draftCollectionId) ||
            (runsByCollection.get(collection.id)?.length ?? 0) > 0,
        )
      : rows;
    return filtered;
  }, [collections, query, runsByCollection, draftMatchesQuery, draftCollectionId]);
  const collectionIds = useMemo(
    () => collectionRows.map((collection) => collection.id),
    [collectionRows],
  );

  const canReorderCollections =
    !query && collectionRows.length > 1 && !isReorderingCollections;

  // Empty states. Waits for the collections query, so "No projects yet" never
  // flashes before the list arrives. A search that matches nothing says so
  // instead of leaving the sidebar blank.
  const hasNoProjects = !!collections && collectionRows.length === 0;
  const hasNoMatches =
    !!query &&
    pinnedRuns.length === 0 &&
    collectionRows.length === 0 &&
    !draftInRecents &&
    standaloneRuns.length === 0;

  const persistCollectionOrder = (orderedIds: string[]) => {
    if (!account) return;
    void reorderCollections({ accountId: account.id, orderedIds })
      .unwrap()
      .catch((error) => {
        console.error("Failed to reorder projects:", error);
        toast.error("Failed to reorder projects");
      });
  };

  const handleOpenPage = (run: RecentRun, pageId: string) => {
    dispatch(updateAtlasPageChat({
      ownerKey: JSON.stringify([backendId ?? "local", run.accountId]),
      id: pageId,
      patch: { runId: run.id, spaceId: run.spaceId, mode: "details" },
    }));
    navigate(`/atlas/${encodeURIComponent(pageId)}`);
  };

  const handleDeleteRun = async () => {
    if (!deleteRunTarget) return;
    setIsDeletingRun(true);
    try {
      await deleteChat(deleteRunTarget);
      setDeleteRunTarget(null);
    } catch {
      // Reported by the hook; the dialog stays up so the click can be retried.
    } finally {
      setIsDeletingRun(false);
    }
  };

  const openCollectionMenu = (
    collection: Collection,
    event: ReactMouseEvent<HTMLElement>,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuPosition({ x: rect.right, y: rect.bottom + 4 });
    setMenuCollection(collection);
  };

  const handleDeleteCollection = async () => {
    if (!deleteTarget || !account) return;
    setIsDeletingCollection(true);
    try {
      await removeCollection({
        id: deleteTarget.id,
        accountId: account.id,
      }).unwrap();
      setDeleteTarget(null);
    } catch (error) {
      console.error("Failed to delete collection:", error);
      toast.error("Failed to delete project");
    } finally {
      setIsDeletingCollection(false);
    }
  };

  const renderChat = (run: RecentRun, inProject = false) => {
    const device = run.isReplica ? bridgeBackend(bridgeStatus, run.ownerBackendId) : undefined;
    const provider = getProviderVariantById(run.providerId);
    const linkedPageId = run.configSnapshot?.atlasPageId;
    const pageId = typeof linkedPageId === "string" ? linkedPageId.trim() : "";
    const canOpenPage = !run.isReplica && provider?.supportsAtlas && run.mode === "work" && !!run.spaceId && !!pageId;
    return <ChatItem
      key={run.id}
      run={run}
      inProject={inProject}
      device={device}
      variant={provider?.variant ?? "null"}
      isActive={activeTab === run.id}
      onSelect={() => void handleSelectChat(run)}
      onOpenPage={canOpenPage ? () => void handleOpenPage(run, pageId) : undefined}
      onArchive={() => void archiveChat(run)}
      onDelete={() => setDeleteRunTarget(run)}
      onRename={(title) => void renameChat(run, title)}
      collections={collections ?? []}
      onMove={(collectionId) => void moveChat(run, collectionId)}
      isPinned={run.pinnedAt !== null}
      onTogglePin={() => void toggleChatPin(run)}
    />;
  };

  if (isLoading) {
    return (
      <div className="py-4 text-center">
        <Text as="span" size="xs" tone="muted">
          Loading…
        </Text>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pb-2">
      {/* No empty state: an unused Pinned header would be a permanent row
          explaining a feature nobody asked for. */}
      {pinnedRuns.length > 0 && (
        <SidebarGroupSection
          groupKey="pinned"
          label="Pinned"
          labelWeight="medium"
          labelTint="text-primary-500"
          count={pinnedRuns.length}
        >
          <div className="flex flex-col space-y-0.5 mt">
            {pinnedRuns.map((run) => renderChat(run))}
          </div>
        </SidebarGroupSection>
      )}
      {(collectionRows.length > 0 || !query) && (
        <div>
          <div className="flex items-center px-2 py-1">
            <Text as="span" size="s" tone="faint" weight="medium">
              Projects
            </Text>
            <div className="ml-auto flex items-center">
              <Button
                variant="icon"
                tooltip="Create project"
                aria-label="Create project"
                onClick={onCreateCollection}
              >
                <Plus className="size-3" />
              </Button>
              {canFilterBySource && (
                <div className="-mr-1 ml-1">
                  <SourceFilterButton
                    sources={sources}
                    onSourceVisibleChange={setSourceVisible}
                  />
                </div>
              )}
            </div>
          </div>
          <SortableList
            ids={collectionIds}
            onReorder={persistCollectionOrder}
            disabled={!canReorderCollections}
            className="flex flex-col gap-1"
          >
            {collectionRows.map((collection: Collection) => {
              const collectionRuns = runsByCollection.get(collection.id) ?? [];
              const hasDraft = collection.id === draftCollectionId && (draftMatchesQuery || collection.name.toLowerCase().includes(query));
              return (
                <SortableItem key={collection.id} id={collection.id}>
                  {(sortHandle) => (
                    <SidebarGroupSection
                      groupKey={`collection-${collection.id}`}
                      revealKey={hasDraft ? location.key : undefined}
                      label={collection.name}
                      labelWeight="medium"
                      icon={(expanded) => (
                        <ProjectIcon
                          icon={collection.icon}
                          projectName={collection.name}
                          expanded={expanded}
                        />
                      )}
                      count={collectionRuns.length + Number(hasDraft)}
                      action={{
                        label: "New chat in project",
                        onClick: () => onNewChatInCollection(collection.id),
                      }}
                      secondaryAction={{
                        label: "Project options",
                        onClick: (event) =>
                          openCollectionMenu(collection, event),
                        icon: (
                          <Option className="size-3 text-primary-800 dark:text-primary-200" />
                        ),
                      }}
                      sortHandle={sortHandle}
                    >
                      <div className="flex flex-col space-y-0.5">
                        {hasDraft && <DraftChatItem inProject providerId={activeSpace?.providerId} onSelect={focusDraft} />}
                        {collectionRuns.map((run) => renderChat(run, true))}
                        {!hasDraft && !collectionRuns.length && (
                          <div className={`flex items-center ${SIDEBAR_PROJECT_CHILD_ROW_CLASS}`}>
                            <Text as="span" size="xs" tone="muted">
                              No chats
                            </Text>
                          </div>
                        )}
                      </div>
                    </SidebarGroupSection>
                  )}
                </SortableItem>
              );
            })}
          </SortableList>
          {hasNoProjects && (
            <Text size="xs" tone="subtle" className="px-2 py-3">No projects yet</Text>
          )}
        </div>
      )}
      {(draftInRecents || standaloneRuns.length > 0) && (
        <SidebarGroupSection
          groupKey="recents"
          revealKey={draftInRecents ? location.key : undefined}
          label="Recents"
          labelWeight="medium"
          labelTint="text-primary-500"
          // What the section actually lists: the tail past RECENTS_LIMIT is not
          // reachable from here, so counting it would promise rows that never
          // arrive.
          count={Math.min(standaloneRuns.length, RECENTS_LIMIT) + Number(draftInRecents)}
        >
          <div className="flex flex-col space-y-0.5">
            {draftInRecents && <DraftChatItem providerId={activeSpace?.providerId} onSelect={focusDraft} />}
            {standaloneRuns
              .slice(0, RECENTS_LIMIT)
              .map((run) => renderChat(run))}
          </div>
        </SidebarGroupSection>
      )}
      {hasNoMatches && <EmptyListNote>No matching chats</EmptyListNote>}

      <DropdownMenu
        isOpen={!!menuCollection}
        aria-label="Project actions"
        position={menuPosition}
        origin="top-left"
        onClose={() => setMenuCollection(null)}
      >
        <DropdownMenuItem
          onClick={() => {
            setSettingsCollection(menuCollection);
            setMenuCollection(null);
          }}
        >
          <Settings className="size-3.5" />
          <span>Project settings</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="danger"
          onClick={() => {
            setDeleteTarget(menuCollection);
            setMenuCollection(null);
          }}
        >
          <Trash className="size-3.5" />
          <span>Delete</span>
        </DropdownMenuItem>
      </DropdownMenu>
      {settingsCollection && account && (
        <CollectionSettingsModal
          key={settingsCollection.id}
          accountId={account.id}
          collection={settingsCollection}
          onClose={() => setSettingsCollection(null)}
        />
      )}
      <DeleteConfirmationModal
        isOpen={!!deleteTarget}
        isDeleting={isDeletingCollection}
        title={`Delete ${deleteTarget?.name ?? "project"}?`}
        // Says what actually happens: the module detaches runs and removes only
        // the project's own sources, so nobody has to guess whether deleting a
        // project takes its chats with it.
        description="The chats inside move back to Recents and stay. Files added to this project are deleted."
        onConfirm={() => void handleDeleteCollection()}
        onCancel={() => setDeleteTarget(null)}
      />
      <DeleteConfirmationModal
        isOpen={!!deleteRunTarget}
        isDeleting={isDeletingRun}
        title={`Delete ${deleteRunTarget ? chatLabel(deleteRunTarget) : "chat"}?`}
        // Names the reversible neighbour, so the choice between the two menu
        // entries is clear at the moment it matters.
        description="This chat and its messages are permanently deleted. Archive instead to keep it recoverable from Settings → Archive."
        onConfirm={() => void handleDeleteRun()}
        onCancel={() => setDeleteRunTarget(null)}
      />
    </div>
  );
}

/** The empty-list line the workspace list shows, so both sidebars read alike. */
function EmptyListNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center justify-center h-16">
      <Text size="s" tone="faint">{children}</Text>
    </div>
  );
}
