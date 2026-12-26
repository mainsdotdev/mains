import { useContext } from "react";
import { useStore } from "react-redux";
import { TerminalActionsContext } from "./split/terminal-actions";
import type { WorkspaceChatPane } from "./split/layout";
import { canStartSideChat, openSideChat } from "./split/side-chat";
import { OpenSplitContext } from "./split/context";
import { matchPath, useLocation, useNavigate } from "react-router-dom";
import type { AssistantAvatar } from "@mains/contracts/assistants";
import type { BrowserHistoryEntryViewModel } from "@/features/workspace/components/browser-history-panel";
import { RECENT_LIMIT, RECENT_WORKSPACE_LIMIT } from "@/lib/redux/slices/recentItemsSlice";
import { isProviderId } from "@mains/contracts/provider-ids";
import { runIdFromOwnerKey } from "../../../shared/ui-state-keys";
import { chatLabel } from "./sidebar/chat-item";
import type { NewMenuItem } from "../../../shared/new-menu";
import { assistantChatHref, assistantHref } from "@/features/assistants/lib/assistant-navigation";
import { assistantsReadyForWork } from "@/features/assistants/lib/assistant-ui";
import { useAtlasOwnerKey } from "@/features/atlas/hooks/use-atlas-tabs";
import { requestAtlasPage } from "@/features/atlas/lib/page-actions";
import { PLAYBOOKS_PATH, playbookHref } from "@/features/playbooks/lib/navigation";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { isAssistantsRoute, isAtlasRoute, isPlaybooksRoute } from "@/lib/layout";
import { useCapabilities } from "@/lib/platform";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { assistantsApi } from "@/lib/redux/api/assistantsApi";
import { atlasApi, useCreateAtlasPageMutation } from "@/lib/redux/api/atlasApi";
import { playbooksApi, useCreatePlaybookMutation, usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { runsApi } from "@/lib/redux/api/runsApi";
import { workspaceApi, type Workspace } from "@/lib/redux/api/workspaceApi";
import type { RootState } from "@/lib/redux";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";

export interface NewMenuAction {
  item: NewMenuItem;
  avatar?: AssistantAvatar;
  pageIcon?: string;
  run(): void | Promise<void>;
}

export interface NewMenuCatalog {
  actions: NewMenuAction[];
  recents: number[];
  currentWorkspace?: number;
}

async function browserVisits(): Promise<BrowserHistoryEntryViewModel[]> {
  try {
    const result = await window.api?.browser?.getHistory?.();
    if (result?.success && Array.isArray(result.data)) return result.data;
  } catch {
    // A missing browser service must not block the other categories.
  }
  return [];
}

export function useNewMenuActions(browserEnabled: boolean, newChat?: Pick<WorkspaceChatPane, "workspaceId" | "spaceId">) {
  const location = useLocation();
  const split = useContext(OpenSplitContext);
  const terminal = useContext(TerminalActionsContext);
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const { currentData: account } = useGetAccountQuery();
  const atlas = isAtlasRoute(location.pathname);
  const playbooks = isPlaybooksRoute(location.pathname);
  const matesRoute = isAssistantsRoute(location.pathname);
  const showMates = !atlas && !playbooks;
  const showBooks = !atlas && !matesRoute;
  const showPages = !playbooks && !matesRoute;
  const atlasPage = !!matchPath("/atlas/:itemId", location.pathname);
  const { currentData: supportsPlaybooks, isLoading: checkingSupport } = usePlaybookSupportQuery(undefined, { skip: !showBooks });
  const [createPage] = useCreateAtlasPageMutation();
  const [createPlaybook] = useCreatePlaybookMutation();
  const ownerKey = useAtlasOwnerKey(account?.id ?? "");
  const backendId = useAppSelector(state => state.backends.activeBackendId ?? "local");
  const visits = useAppSelector(state => state.recentItems?.byOwner[ownerKey]);
  const workspaceVisits = useAppSelector(state => state.recentItems?.workspacesByOwner?.[ownerKey]);
  const browser = useBrowserPanel();
  const { embeddedBrowser } = useCapabilities();
  const scope = JSON.stringify([location.key, ownerKey, browser.tabOwnerKey, browserEnabled, terminal?.scope, newChat?.workspaceId, newChat?.spaceId]);

  // Load only when invoked. The native surface receives display data and
  // returns an index into this exact snapshot, even if a query updates later.
  async function load(current: () => boolean): Promise<NewMenuCatalog> {
    if (!account) return { actions: [], recents: [] };
    const accountId = account.id;
    const options = { subscribe: false };
    const canBrowse = browserEnabled && embeddedBrowser;
    const [team, books, pages, history, chats, workspaces, gitStates] = await Promise.all([
      !showMates ? undefined : dispatch(assistantsApi.endpoints.assistantOverview.initiate(accountId, options)),
      showBooks && supportsPlaybooks ? dispatch(playbooksApi.endpoints.getPlaybooks.initiate(undefined, options)) : undefined,
      !showPages ? undefined : dispatch(atlasApi.endpoints.listAtlas.initiate({ accountId, kind: "page", trashed: false }, options)),
      canBrowse ? browserVisits() : [],
      // One catalog lets workspace Chats lists open immediately in the native popover.
      split && newChat ? dispatch(runsApi.endpoints.listRecentRuns.initiate(
        { accountId, mode: "developer", limit: -1 },
        { ...options, forceRefetch: true },
      )) : undefined,
      split && newChat ? dispatch(workspaceApi.endpoints.listWorkspaces.initiate(undefined, options)) : undefined,
      split && newChat ? dispatch(workspaceApi.endpoints.listWorkspaceGitStates.initiate(undefined, options)) : undefined,
    ]);
    const actions: NewMenuAction[] = [];
    let currentWorkspace: number | undefined;
    if (split && newChat) {
      const available = (workspace: Workspace) =>
        workspace.accountId === accountId && !workspace.isArchived && !workspace.isReplica;
      const isAvailable = (workspaceId: string) => workspaceApi.endpoints.listWorkspaces.select()(store.getState()).data
        ?.some(item => item.id === workspaceId && available(item));
      const branches = new Map(gitStates?.data?.map(state => [state.workspaceId, state.branch]));
      const recentIds = (workspaceVisits ?? []).filter(id => id !== newChat.workspaceId).slice(0, RECENT_WORKSPACE_LIMIT);
      const ranks = new Map([newChat.workspaceId, ...recentIds].map((id, index) => [id, index]));
      const projects = (workspaces?.data ?? []).filter(available)
        .sort((a, b) => (ranks.get(a.id) ?? ranks.size) - (ranks.get(b.id) ?? ranks.size) || a.name.localeCompare(b.name));
      const indexByWorkspace = new Map<string, number>();
      const mainChatId = runIdFromOwnerKey(browser.tabOwnerKey, backendId);
      const parent = chats?.data?.find(run => run.id === mainChatId && run.accountId === accountId);
      for (const workspace of projects) {
        const spawnChat = () => {
          if (isAvailable(workspace.id)) split({ workspaceId: workspace.id, spaceId: newChat.spaceId,
            kind: "chat", id: crypto.randomUUID(), title: "New chat" });
        };
        const branch = branches.has(workspace.id) ? branches.get(workspace.id) : workspace.metadata?.lastBranch;
        const workspaceIndex = actions.push({ item: { kind: "workspace", title: workspace.name, branch: branch ?? undefined },
          run: spawnChat }) - 1;
        indexByWorkspace.set(workspace.id, workspaceIndex);
        actions.push({ item: { kind: "chat", title: "New chat", create: true, workspaceIndex }, run: spawnChat });
        if (parent && parent.workspaceId === workspace.id && workspace.id === newChat.workspaceId && canStartSideChat(parent)) {
          actions.push({ item: { kind: "chat", title: "New side chat", create: true, workspaceIndex }, run: () => {
            if (isAvailable(workspace.id)) openSideChat(split, parent);
          } });
        }
      }
      currentWorkspace = indexByWorkspace.get(newChat.workspaceId);
      for (const run of chats?.data ?? []) {
        const workspaceId = run.workspaceId;
        const workspaceIndex = workspaceId ? indexByWorkspace.get(workspaceId) : undefined;
        if (!workspaceId || workspaceIndex === undefined || run.id === mainChatId || run.accountId !== accountId ||
            run.mode !== "developer" || run.isArchived || run.isReplica || run.assistantId || run.sideChatParentId || !isProviderId(run.providerId)) continue;
        const title = chatLabel(run);
        actions.push({ item: { kind: "chat", title, workspaceIndex }, run: () => {
          if (isAvailable(workspaceId)) split({ kind: "chat", id: run.id, runId: run.id, title, workspaceId,
            spaceId: run.spaceId ?? newChat.spaceId });
        } });
      }
    }
    function openBook(book: {id: string; title: string}) {
      if (split && !matchPath(PLAYBOOKS_PATH, location.pathname)) split({ kind: "playbook", id: book.id, title: book.title || "Untitled playbook" });
      else navigate(playbookHref(book.id));
    }
    function openPage(id: string, title: string) {
      if (split && location.pathname !== "/atlas") return split({ kind: "page", id, title: title || "Untitled page" });
      if (atlasPage) {
        requestAtlasPage({ ownerKey, id });
      } else navigate(`/atlas/${encodeURIComponent(id)}`);
    }
    const mates = assistantsReadyForWork(team?.data);
    if (showMates) actions.push({ item: { kind: "mate", title: "New mate", create: true },
      run: () => {
        const params = new URLSearchParams(matesRoute ? location.search : "");
        params.set("new", "1");
        navigate(`/assistants?${params}`);
      } });
    if (showBooks && supportsPlaybooks) {
      actions.push({ item: { kind: "playbook", title: "New playbook", create: true }, run: async () => {
        const { newPlaybook } = await import("@/features/playbooks/lib/templates");
        if (!current()) return;
        const book = await createPlaybook(newPlaybook()).unwrap();
        if (current()) openBook(book);
      } });
    }
    if (showPages) actions.push({ item: { kind: "page", title: "New Atlas page", create: true }, run: async () => {
      if (atlasPage) return requestAtlasPage({ ownerKey, create: true });
      const collectionId = atlas ? new URLSearchParams(location.search).get("project") : null;
      const page = await createPage({ accountId, title: "Untitled page", collectionId }).unwrap();
      if (current()) openPage(page.item.id, page.item.title);
    } });
    if (canBrowse) {
      actions.push({ item: { kind: "browser", title: "New browser tab", create: true }, run: async () => {
        await browser.newTab();
        if (current()) split?.({ kind: "preview" });
      } });
    }

    if (terminal) {
      actions.push({ item: { kind: "terminal", title: "New terminal", create: true }, run: terminal.create });
    }

    const recent: { index: number; openedAt: number }[] = [];
    function add(id: string, action: NewMenuAction) {
      const index = actions.push(action) - 1;
      const visit = visits?.find(item => item.id === id && item.kind === action.item.kind);
      if (visit) recent.push({ index, openedAt: visit.openedAt });
    }
    for (const mate of mates) {
      add(mate.id, { item: { kind: "mate", title: mate.name }, avatar: mate.avatar, run: () => {
        if (split) split({ kind: "mate", id: mate.id, title: mate.name });
        else navigate(matesRoute ? assistantChatHref(mate.id, "new") : assistantHref(mate.id, "new"));
      } });
    }
    for (const book of books?.data ?? []) {
      add(book.id, { item: { kind: "playbook", title: book.title || "Untitled playbook" }, run: () => openBook(book) });
    }
    for (const page of pages?.data ?? []) {
      if (page.kind !== "page" || page.trashedAt) continue;
      add(page.id, { item: { kind: "page", title: page.title || "Untitled page" },
        pageIcon: page.metadata?.icon, run: () => openPage(page.id, page.title) });
    }

    // Native history is newest first and can contain repeat visits to a site.
    const seen = new Set<string>();
    for (const { url, title, visitedAt } of history) {
      if (seen.size >= RECENT_LIMIT) break;
      if (seen.has(url)) continue;
      seen.add(url);
      const index = actions.push({ item: { kind: "browser", title: title || url }, run: async () => {
        await browser.openUrl(url);
        if (current()) split?.({ kind: "preview" });
      } }) - 1;
      recent.push({ index, openedAt: Date.parse(visitedAt) });
    }
    const recents = recent.sort((a, b) => b.openedAt - a.openedAt).slice(0, RECENT_LIMIT).map(item => item.index);
    return { actions, recents, currentWorkspace };
  }
  return { scope, load, ready: !!account && (!playbooks || !checkingSupport) };
}
