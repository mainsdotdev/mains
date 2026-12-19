import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useLocation, useNavigate, matchPath } from "react-router-dom";
import { assistantChatHref, mateChatKey } from "@/features/assistants/lib/assistant-navigation";
import { PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { useAtlasOwnerKey } from "@/features/atlas/hooks/use-atlas-tabs";
import type { usePreviewPanel } from "@/hooks/use-preview-panel";
import { isAssistantsRoute, isAtlasRoute, isPlaybooksRoute, isWorkspaceRoute } from "@/lib/layout";
import type { RootState } from "@/lib/redux";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { openReviewTab, setEditorMinimized, setReviewMinimized, type WorkspaceState } from "@/lib/redux/slices/workspaceSlice";
import { selectTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";
import { recordVisit } from "@/lib/redux/slices/recentItemsSlice";
import { moveMatePanes, saveSplitLayout, type PreviewGroup } from "@/lib/redux/slices/previewSlice";
import { focusPane, initialLayout, layoutForPreview, layoutWithWorkspacePane, layoutWithTerminals, nextEditorKey, openPane, promoteEditor, promotePane, type Companion, type EditorKind, type FileEditorPane, type Layout, type TerminalPane } from "./layout";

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
function useVisit(ownerKey: string | undefined, kind?: EditorKind, id?: string | null) {
  const dispatch = useAppDispatch();
  useEffect(() => {
    if (ownerKey && kind && id) dispatch(recordVisit({ ownerKey, kind, id, openedAt: Date.now() }));
  }, [dispatch, ownerKey, kind, id]);
}

const NO_TERMINALS: TerminalPane[] = [];

export function useSplitLayout(
  enabled: boolean,
  preview: ReturnType<typeof usePreviewPanel>,
  terminals: TerminalPane[] = NO_TERMINALS,
) {
  const [capacity, setCapacity] = useState(1);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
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
  const layout = promoteEditor(withTerminals, editorKind, editorId);
  const promoted = layout !== withTerminals;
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

  function open(pane: Companion | TerminalPane | { kind: "preview" }) {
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
      return pane.kind === "preview" ? current : openPane(current, pane);
    });
  }
  function openReview(id: string) {
    if (store.getState().workspace.activeWorkspaceId !== id) return;
    store.dispatch(openReviewTab({ inPane: true }));
    open(reviewPane(id));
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

  const mainIcon: EditorKind | "atlas" | "main" = mates ? "mate" : playbooks ? "playbook" : page ? "page" : isAtlasRoute(pathname) ? "atlas" : "main";
  return {
    capacity, setCapacity, select, owner, groupId: groupId ?? ownerKey, accountId: account?.id ?? "", active, layout, setLayout, preview,
    mainPageId: page, mainBookId: book, mainMateId, mainIcon,
    closeMate: active && mainMateId && layout.panes.some(pane => pane.kind === "mate") ? closeMate : undefined,
    openFileEditor: workspacePanes ? open : null,
    openReview: workspacePanes ? openReview : null,
    open: available && account ? open : null,
  };
}

export type SplitController = ReturnType<typeof useSplitLayout>;
