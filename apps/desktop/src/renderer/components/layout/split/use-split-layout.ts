import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui";
import type { ChatDraft } from "./context";
import { useStore } from "react-redux";
import { useLocation, useNavigate, matchPath } from "react-router-dom";
import { assistantChatHref, mateChatKey } from "@/features/assistants/lib/assistant-navigation";
import { PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { getRouteRunId, WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { useAppNavigation } from "@/hooks/use-app-navigation";
import { composerOwnerKey, workspaceViewKey } from "@/features/workspace/lib/ui-context";
import type { ContextTerminalItem } from "@/features/workspace/lib/composer-context";
import { clearWorkspaceTransientUploads } from "@/features/workspace/hooks/use-transient-uploads";
import { useAtlasOwnerKey } from "@/features/atlas/hooks/use-atlas-tabs";
import type { usePreviewPanel } from "@/hooks/use-preview-panel";
import { isAssistantsRoute, isAtlasRoute, isPlaybooksRoute, isWorkspaceRoute } from "@/lib/layout";
import type { RootState } from "@/lib/redux";
import type { Space } from "@/lib/redux/api/spaceApi";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { activateWorkspaceView, addContextItemForKey, clearPendingRunId, forgetWorkspaceChatDraft, openReviewTab, setActiveTab, setComposerContextKey, setEditorMinimized,
  setConversationSettings, setPrimaryChatDraft, setReviewMinimized, type WorkspaceState } from "@/lib/redux/slices/workspaceSlice";
import { selectTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";
import { recordVisit } from "@/lib/redux/slices/recentItemsSlice";
import { setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import { moveMatePanes, promoteWorkspaceChatPane, saveSplitLayout, type PreviewGroup } from "@/lib/redux/slices/previewSlice";
import { isRunOwnerKey, isWorkspaceChatDraftOwnerKey, runIdFromOwnerKey, runOwnerKey } from "../../../../shared/ui-state-keys";
import { focusPane, hidePane, initialLayout, layoutForPreview, layoutWithWorkspacePane, layoutWithTerminals, nextEditorKey, openPane, promoteEditor, promotePane, type Companion, type EditorKind, type FileEditorPane, type Layout, type TerminalPane, type WorkspaceChatPane } from "./layout";

function chatLayout(group: PreviewGroup | undefined, owner: string) {
  const saved = group?.split && (!group.split.owner || group.split.owner === owner) ? group.split.layout : initialLayout;
  return layoutForPreview(saved, group?.tabs ?? [], group?.activeTabId ?? null, !!group?.open);
}

function fileEditor(workspaceId: WorkspaceState["activeWorkspaceId"], file: WorkspaceState["selectedFile"]): FileEditorPane | undefined {
  return workspaceId && file?.type === "file" ? { kind: "editor", id: workspaceId, title: file.name } : undefined;
}

function reviewPane(workspaceId: string) {
  return { kind: "review" as const, id: workspaceId, title: "Review" };
}

// Observe navigation independently of the New button. Opening from the rail
// or restoring a pane counts as a visit, but renaming or resizing it does not.
function useVisit(ownerKey: string | undefined, kind?: EditorKind | "workspace", id?: string | null) {
  const dispatch = useAppDispatch();
  useEffect(() => {
    if (ownerKey && kind && id) dispatch(recordVisit({ ownerKey, kind, id, openedAt: Date.now() }));
  }, [dispatch, ownerKey, kind, id]);
}

const NO_TERMINALS: TerminalPane[] = [];
const NO_SPACES: readonly Space[] = [];

export function useSplitLayout(
  enabled: boolean,
  preview: ReturnType<typeof usePreviewPanel>,
  terminals: TerminalPane[] = NO_TERMINALS,
  allSpaces: readonly Space[] = NO_SPACES,
) {
  const [capacity, setCapacity] = useState(1);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { remember } = useAppNavigation();
  const sendingDrafts = useRef(new Set<string>());
  const setChatBusy = useCallback((id: string, busy: boolean) => {
    if (busy) sendingDrafts.current.add(id);
    else sendingDrafts.current.delete(id);
  }, []);
  const store = useStore<RootState>();
  const { currentData: account } = useGetAccountQuery();
  const owner = useAtlasOwnerKey(account?.id ?? "");
  const { canOpen, ownerKey, group, isExpanded } = preview;
  const page = useMemo(() => matchPath("/atlas/:itemId", pathname)?.params.itemId, [pathname]);
  const book = useMemo(() => matchPath(PLAYBOOKS_PATH + "/:id", pathname)?.params.id, [pathname]);
  const playbooks = isPlaybooksRoute(pathname);
  const mates = isAssistantsRoute(pathname);
  const mateParams = mates ? new URLSearchParams(search) : null;
  const mainMateId = mateParams?.get("assistant");
  const editorKind = playbooks ? "playbook" : "page";
  const editorId = playbooks ? book : page;
  const groupId = group.split?.owner === owner ? group.split.id : undefined;
  const available = enabled && canOpen;
  const workspacePanes = available && !!account && isWorkspaceRoute(pathname) && preview.workspaceScoped;
  const workspaceId = useAppSelector(state => state.workspace?.activeWorkspaceId);
  const file = useAppSelector(state => state.workspace?.selectedFile);
  const editorMinimized = useAppSelector(state => !!state.workspace?.editorMinimized);
  const reviewOpen = useAppSelector(state => !!state.workspace?.reviewTabOpen);
  const reviewMinimized = useAppSelector(state => !!state.workspace?.reviewMinimized);
  const editor = workspacePanes ? fileEditor(workspaceId, file) : undefined;
  const review = workspacePanes && workspaceId && reviewOpen ? reviewPane(workspaceId) : undefined;
  const savedLayout = available
    ? layoutWithWorkspacePane(layoutWithWorkspacePane(chatLayout(group, owner), "editor", editor, editorMinimized), "review", review, reviewMinimized)
    : initialLayout;
  const withTerminals = layoutWithTerminals(savedLayout, workspacePanes ? terminals : NO_TERMINALS);
  const eligible = withTerminals.panes.filter(pane => pane.kind !== "chat" || workspacePanes);
  const recent = withTerminals.recent.filter(key => eligible.some(pane => pane.key === key));
  const scoped = eligible.length === withTerminals.panes.length ? withTerminals
    : { ...withTerminals, panes: eligible, recent: recent.length ? recent : ["main"] };
  const layout = promoteEditor(scoped, editorKind, editorId);
  const promoted = layout !== scoped;
  const setLayout = useCallback((update: (current: Layout) => Layout) => {
    // Read at event time: a preview activation and a pane focus can occur
    // in the same event, before the subscribed component has rendered.
    const { preview, workspace } = store.getState();
    const groups = preview.byOwner;
    // A pending Mate send can outlive the draft-to-run handoff. Follow the
    // original group, but never recreate a closed group or edit a new draft.
    const key = groupId && groups[ownerKey]?.split?.id !== groupId
      ? Object.keys(groups).find(id => groups[id].split?.id === groupId)
      : ownerKey;
    if (!key) return;
    const latest = groups[key];
    const saved = latest?.split?.owner === owner ? latest.split : undefined;
    if (groupId && !saved) return;
    const currentWorkspaceId = workspacePanes && workspace?.activeWorkspaceId === workspaceId ? workspaceId : null;
    const currentEditor = currentWorkspaceId ? fileEditor(currentWorkspaceId, workspace.selectedFile) : undefined;
    const currentReview = currentWorkspaceId && workspace.reviewTabOpen ? reviewPane(currentWorkspaceId) : undefined;
    const withEditor = layoutWithWorkspacePane(chatLayout(latest, owner), "editor", currentEditor, !!workspace?.editorMinimized);
    const withReview = layoutWithWorkspacePane(withEditor, "review", currentReview, !!workspace?.reviewMinimized);
    const current = layoutWithTerminals(withReview, currentWorkspaceId ? terminals : NO_TERMINALS);
    const next = update(promoteEditor(current, editorKind, editorId));
    if (next === current) return;
    for (const pane of [currentEditor, currentReview]) {
      if (!pane) continue;
      const key = pane.kind + ":" + pane.id;
      if (!next.panes.some(item => item.key === key)) continue;
      const minimized = !next.recent.includes(key);
      if (pane.kind === "editor" && minimized !== !!workspace.editorMinimized) store.dispatch(setEditorMinimized(minimized));
      if (pane.kind === "review" && minimized !== !!workspace.reviewMinimized) store.dispatch(setReviewMinimized(minimized));
    }
    store.dispatch(saveSplitLayout({ ownerKey: key, split: {
      owner, id: saved?.id ?? crypto.randomUUID(), layout: next,
    } }));
  }, [store, ownerKey, owner, groupId, editorKind, editorId, workspacePanes, workspaceId, terminals]);

  // Navigating within a library reuses the same group. A minimized primary pane
  // must become visible again when it takes on a different page or library.
  const routeKey = mates ? JSON.stringify([pathname, mainMateId, mateParams?.get("run"), mateParams?.get("tab")]) : pathname;
  const previousPath = useRef(routeKey);
  useLayoutEffect(() => {
    if (promoted || (available && previousPath.current !== routeKey && (mates || playbooks || isAtlasRoute(pathname)))) {
      setLayout(current => focusPane(current, "main"));
    }
    previousPath.current = routeKey;
  }, [available, routeKey, pathname, mates, playbooks, promoted, setLayout]);

  // Only a user selection changes the shortcut target. When minimizing a
  // shell, the sibling that inherits focus must not steal the next toggle.
  function select(key: string, previewId?: string) {
    if (previewId) preview.select(previewId);
    const pane = layout.panes.find(item => item.key === key);
    if (pane?.kind === "terminal" && workspaceId) {
      const backend = store.getState().backends.activeBackendId ?? "local";
      store.dispatch(selectTerminal({ key: terminalWorkspaceKey(backend, workspaceId), id: pane.id }));
    }
    setLayout(current => focusPane(current, key));
  }

  function open(pane: Companion | TerminalPane | { kind: "preview" }, draft?: ChatDraft) {
    if (pane.kind === "chat" && pane.sideChatParentId && !pane.runId && draft) {
      const { key } = chatOwner(pane);
      if (!workspacePanes || !key) {
        toast.error("The original chat’s provider is unavailable.");
        return;
      }
      if (draft.selection) attachChatSelection(key, draft.selection);
      if (draft.settings) store.dispatch(setConversationSettings({ key, settings: draft.settings }));
    }
    if (pane.kind !== "editor" && pane.kind !== "review") preview.reveal();
    if (group.expanded) preview.toggleExpanded();
    if (mates && !mainMateId && pane.kind === "mate") {
      switchMate(pane);
      return;
    }
    if (pane.kind === "mate" && pane.id === mainMateId && mateParams?.get("run") === "new") {
      if (mateParams.has("tab")) navigate(assistantChatHref(pane.id, "new"));
      setLayout(current => focusPane(current, "main"));
      return;
    }
    setLayout(current => {
      if (pane.kind === editorKind && pane.id === editorId) return focusPane(current, "main");
      if (pane.kind === "preview") return current;
      if (pane.kind !== "chat") return openPane(current, pane);
      if (!workspacePanes) return current;
      const backendId = store.getState().backends.activeBackendId ?? "local";
      if (pane.runId && isRunOwnerKey(ownerKey, backendId, pane.runId)) return focusPane(current, "main");
      if (pane.sideChatParentId) {
        const parent = current.panes.find(item => item.kind === "chat" && item.runId === pane.sideChatParentId);
        return openPane(focusPane(current, parent?.key ?? "main"), pane);
      }
      const lastChat = [...current.recent].reverse().find(key => current.panes.some(item =>
        item.key === key && (item.kind === "main" || item.kind === "chat")));
      return openPane(focusPane(current, lastChat ?? "main"), pane);
    });
  }
  function openReview(id: string) {
    if (store.getState().workspace.activeWorkspaceId !== id) return;
    store.dispatch(openReviewTab({ inPane: true }));
    open(reviewPane(id));
  }

  function chatOwner(pane: WorkspaceChatPane) {
    const profile = allSpaces.find(space => space.id === pane.spaceId);
    const key = !pane.runId && !profile ? null : composerOwnerKey({
      backendId: store.getState().backends.activeBackendId, mode: "developer",
      workspaceId: pane.workspaceId, spaceId: pane.spaceId, providerId: profile?.providerId ?? "", draftId: pane.id }, pane.runId ?? null);
    return { key, profile };
  }

  function attachChatSelection(key: string, text: string) {
    store.dispatch(addContextItemForKey({ key, item: { kind: "chat-selection", id: crypto.randomUUID(), text } }));
  }

  function addChatQuote(runId: string, text: string) {
    const { backends } = store.getState();
    const key = runOwnerKey(backends.activeBackendId, runId);
    const target = ownerKey === key ? "main" : layout.panes.find(item => item.kind === "chat" && item.runId === runId)?.key;
    if (!target) {
      toast.error("Reopen the original conversation to add this quote.");
      return;
    }
    attachChatSelection(key, text);
    select(target);
  }

  function addTerminalSelection(item: ContextTerminalItem) {
    // The terminal itself has focus. Use the last chat in this workspace,
    // even when a narrow window has pushed it out of view.
    const chat = [...layout.recent].reverse().map(key => layout.panes.find(pane => pane.key === key))
      .find(pane => pane?.kind === "main" || (pane?.kind === "chat" && pane.workspaceId === workspaceId));
    const key = chat?.kind === "chat" ? chatOwner(chat).key : ownerKey;
    if (!key) {
      toast.error("Choose an available provider in the chat first.");
      return;
    }
    store.dispatch(addContextItemForKey({ key, item }));
    const target = chat?.key ?? "main";
    if (!layout.recent.slice(-capacity).includes(target)) select(target);
  }

  function closeWorkspaceChat(visibleKeys: readonly string[]) {
    const { workspace, backends, preview: currentPreview } = store.getState();
    const backendId = backends.activeBackendId;
    const viewKey = workspace.workspaceViewKey;
    if (!workspacePanes || !workspaceId || !viewKey || workspace.activeWorkspaceId !== workspaceId ||
        workspace.composerContextKey !== ownerKey) return;
    const current = chatLayout(currentPreview.byOwner[ownerKey], owner);
    const candidates = current.panes.filter(pane => pane.kind === "chat").filter(pane => !pane.sideChatParentId);
    const ordered = [...current.recent].reverse().flatMap(key => candidates.filter(pane => pane.key === key));
    const ready = [...ordered, ...candidates.filter(pane => !current.recent.includes(pane.key))]
      .filter(pane => !sendingDrafts.current.has(pane.id));
    const next = ready.find(pane => visibleKeys.includes(pane.key)) ?? ready[0];
    if (!next) {
      if (candidates.length) toast.error("Wait for the other chat to finish starting.");
      return;
    }

    const { key: nextOwner, profile } = chatOwner(next);
    if (!nextOwner) {
      toast.error("Choose an available provider in the other chat first.");
      return;
    }
    const nextWorkspace = next.workspaceId;
    const nextView = workspaceViewKey({ backendId, mode: "developer", workspaceId: nextWorkspace });
    const previousDraft = workspace.primaryChatDraftByView?.[viewKey];
    if (previousDraft && isWorkspaceChatDraftOwnerKey(ownerKey, backendId ?? "local", workspaceId, previousDraft.id)) {
      store.dispatch(forgetWorkspaceChatDraft({ backendId: backendId ?? "local", workspaceId, draftId: previousDraft.id }));
      clearWorkspaceTransientUploads(backendId ?? "local", workspaceId, previousDraft.id);
    }
    store.dispatch(promoteWorkspaceChatPane({ fromKey: ownerKey, toKey: nextOwner, nextKey: next.key,
      previousRunId: runIdFromOwnerKey(ownerKey, backendId ?? "local") }));
    if (nextWorkspace !== workspaceId) store.dispatch(activateWorkspaceView({
      key: nextView, workspaceId: nextWorkspace, backendId, providerId: profile?.providerId ?? workspace.selectedProviderId,
    }));
    if (!next.runId) store.dispatch(setPrimaryChatDraft({ viewKey: nextView, id: next.id, spaceId: next.spaceId }));
    const tab = next.runId ?? "new-run";
    store.dispatch(clearPendingRunId());
    store.dispatch(setActiveTab(tab));
    store.dispatch(setSessionPanelOpen(false));
    store.dispatch(setComposerContextKey(nextOwner));
    if (nextWorkspace !== workspaceId || getRouteRunId(pathname)) {
      navigate(`${WORKSPACE_BASE_PATH}/${encodeURIComponent(nextWorkspace)}`, { replace: true });
    }
    else remember?.({ workspaceId, tab }, { submitted: true });
  }

  function closeWorkspaceChatPane(key: string) {
    setLayout(current => {
      const next = hidePane(current, key, true);
      const visibleKeys = next.recent.slice(-capacity);
      return next.panes.some(pane => (pane.kind === "main" || pane.kind === "chat") && visibleKeys.includes(pane.key))
        ? next : focusPane(next, "main");
    });
  }

  function closeMate() {
    const current = chatLayout(store.getState().preview.byOwner[ownerKey], owner);
    const nextKey = nextEditorKey(current, "mate");
    const next = current.panes.find(pane => pane.key === nextKey);
    if (next?.kind === "mate") switchMate(next, next.key);
  }
  function switchMate(mate: Extract<Companion, { kind: "mate" }>, nextKey?: string) {
    const backendId = store.getState().backends.activeBackendId;
    const toKey = mateChatKey(backendId, mate.id, mate.runId);
    if (ownerKey === toKey && nextKey) setLayout(current => promotePane(current, nextKey));
    else if (ownerKey !== toKey) {
      store.dispatch(moveMatePanes({ fromKey: ownerKey, toKey, nextKey }));
      if (group.tabs.some(tab => tab.kind === "browser")) {
        void window.api?.browser?.reassignTabs?.(ownerKey, toKey).catch(error => console.error("Could not move the Mate's browser tabs", error));
      }
    }
    navigate(assistantChatHref(mate.id, mate.runId ?? "new"), { replace: !!mainMateId });
  }
  const active = available && layout.panes.length > 1 && !isExpanded;

  const visitOwner = account?.id ? owner : undefined;
  const focused = active ? layout.panes.find(pane => pane.key === layout.recent.at(-1)) : undefined;
  const companion = focused && (focused.kind === "page" || focused.kind === "playbook" || focused.kind === "mate") ? focused : undefined;
  useVisit(visitOwner, "page", page);
  useVisit(visitOwner, "playbook", book);
  useVisit(visitOwner, "mate", mainMateId);
  useVisit(visitOwner, companion?.kind, companion?.id);
  useVisit(visitOwner, "workspace", workspacePanes ? workspaceId : undefined);
  useVisit(visitOwner, "workspace", focused?.kind === "chat" ? focused.workspaceId : undefined);

  const mainIcon: EditorKind | "atlas" | "main" = mates ? "mate" : playbooks ? "playbook" : page ? "page" : isAtlasRoute(pathname) ? "atlas" : "main";
  return {
    capacity, setCapacity, select, owner, groupId: groupId ?? ownerKey, accountId: account?.id ?? "", active, layout, setLayout, preview,
    mainPageId: page, mainBookId: book, mainMateId, mainIcon,
    closeMate: active && mainMateId && layout.panes.some(pane => pane.kind === "mate") ? closeMate : undefined,
    addChatQuote: workspacePanes ? addChatQuote : null,
    workspaceChats: workspacePanes, closeWorkspaceChat, closeWorkspaceChatPane, setChatBusy, addTerminalSelection,
    openFileEditor: workspacePanes ? open : null,
    openReview: workspacePanes ? openReview : null,
    open: available && account ? open : null,
  };
}

export type SplitController = ReturnType<typeof useSplitLayout>;
