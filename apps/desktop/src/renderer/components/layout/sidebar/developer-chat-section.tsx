import { useState, type ReactNode } from "react";
import type { ChatSection, ChatSectionChatsQuery } from "@mains/contracts/chat-sections";
import { Button, DropdownMenu, DropdownMenuItem, Text } from "@/components/ui";
import { Edit, Option, Trash } from "@/components/ui/icons";
import { useListChatSectionChatsInfiniteQuery, type RecentRun } from "@/lib/redux/api";
import { SIDEBAR_PROJECT_ITEMS_CLASS } from "@/lib/sidebar-layout";
import { SIDEBAR_ACTION_ICON, SidebarGroupSection } from "./sidebar-group-section";

export function DeveloperChatSection({ section, query, recentById, workspaceIds, renderChat, onRename, onDelete }: {
  section: ChatSection;
  query: Omit<ChatSectionChatsQuery, "sectionId">;
  recentById: ReadonlyMap<string, RecentRun>;
  workspaceIds: ReadonlySet<string>;
  renderChat: (run: RecentRun) => ReactNode;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const nameMatchesSearch = !!query.search && section.name.toLocaleLowerCase().includes(query.search);
  const { currentData, isFetching, isError, hasNextPage, fetchNextPage, refetch } =
    useListChatSectionChatsInfiniteQuery(nameMatchesSearch
      ? { accountId: query.accountId, providerId: query.providerId, sectionId: section.id }
      : { ...query, sectionId: section.id }, { refetchOnMountOrArgChange: true });
  const chats = new Map<string, RecentRun>();
  for (const page of currentData?.pages ?? []) {
    for (const run of page.chats) {
      if (!run.workspaceId || !workspaceIds.has(run.workspaceId)) continue;
      // Recent data also drives Pinned and Projects. A stale page must yield
      // when that list already places this chat somewhere else.
      const recent = recentById.get(run.id);
      if (recent && (recent.pinnedAt != null || recent.chatSectionId !== section.id)) continue;
      chats.set(run.id, recent ?? run);
    }
  }
  if (query.search && !nameMatchesSearch && !chats.size && !isFetching && !isError && !hasNextPage) return null;

  return <>
    <SidebarGroupSection groupKey={"code-chat-section-" + section.id} label={section.name} labelWeight="medium"
      labelTint="text-primary-500" count={chats.size} secondaryAction={{
        label: "Options for " + section.name, icon: <Option className={SIDEBAR_ACTION_ICON} />,
        menuOpen: menuPosition !== null, onClick: (event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenuPosition(menuPosition ? null : { x: rect.right, y: rect.bottom + 4 });
        },
      }}>
      <div className={SIDEBAR_PROJECT_ITEMS_CLASS}>
        {[...chats.values()].map(renderChat)}
        {isError ? <div role="alert" className="px-2.5 py-1.5 text-xs text-primary-500">
          Could not load section. <Button className="underline" onClick={() => void refetch()}>Retry</Button>
        </div> : !chats.size && !hasNextPage && <Text size="xs" tone="muted" className="px-2.5 py-1.5">
          {isFetching ? "Loading chats…" : "No chats"}
        </Text>}
        {hasNextPage && !isError && <Button className="px-2.5 py-1.5 text-left text-xs text-primary-500"
          disabled={isFetching} onClick={() => void fetchNextPage()}>
          {isFetching ? "Loading…" : "Show more"}
        </Button>}
      </div>
    </SidebarGroupSection>
    <DropdownMenu isOpen={menuPosition !== null} aria-label="Section actions" position={menuPosition ?? { x: 0, y: 0 }}
      origin="top-left" onClose={() => setMenuPosition(null)}>
      <DropdownMenuItem onClick={() => { setMenuPosition(null); onRename(); }}>
        <Edit className="size-3.5" /><span>Rename section</span>
      </DropdownMenuItem>
      <DropdownMenuItem variant="danger" onClick={() => { setMenuPosition(null); onDelete(); }}>
        <Trash className="size-3.5" /><span>Delete section</span>
      </DropdownMenuItem>
    </DropdownMenu>
  </>;
}
