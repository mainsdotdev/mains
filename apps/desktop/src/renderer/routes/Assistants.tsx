import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { RootState } from "@/lib/redux";
import { useGetAccountQuery } from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setWorkspaceGroupExpanded } from "@/lib/redux/slices/appSettingsSlice";
import { setPreviewOpen } from "@/lib/redux/slices/previewSlice";
import { useAssistantOverviewQuery, useAssistantConversationsQuery, useArchiveAssistantMutation } from "@/lib/redux/api/assistantsApi";
import { Button } from "@/components/ui";
import { Bot, Plus } from "@/components/ui/icons";
import { AssistantProfileHeader } from "@/features/assistants/components/assistant-profile-header";
import { assistantAccountOwner, assistantConversationOwner, closeAssistantConversation, rememberAssistantScreen, reportAssistantAvatar, visitAssistantConversation, replaceAssistantConversationDraft } from "@/lib/redux/slices/assistantsSlice";
import { AssistantProfileForm } from "@/features/assistants/components/assistant-profile-form";
import { AssistantInfoPanel } from "@/features/assistants/components/assistant-info-panel";
import { AssistantChat } from "@/features/assistants/components/assistant-chat";
import { AssistantTeamWork } from "@/features/assistants/components/assistant-team-work";
import { AssistantRobotAvatar } from "@/features/assistants/components/assistant-robot-avatar";
import { useAssistantAvatarActivity } from "@/features/assistants/hooks/use-assistant-avatar-activity";
import { useAssistantUpdates } from "@/features/assistants/hooks/use-assistant-updates";
import { usePreviewPanel } from "@/hooks/use-preview-panel";
import { ASSISTANT_INFO_TABS, assistantHref, assistantTeamGroupKey, type AssistantInfoTab } from "@/features/assistants/lib/assistant-navigation";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { isAvatarWorking, overviewAvatarState, type AssistantAvatarState } from "@/features/assistants/lib/assistant-avatar-activity";
import { composerOwnerKey } from "@/features/workspace/lib/ui-context";
import { runOwnerKey } from "../../shared/ui-state-keys";

function writePanelTab(params: URLSearchParams, tab?: AssistantInfoTab) {
  if (tab) {
    params.set("tab", tab);
    params.delete("panel");
  } else {
    params.delete("tab");
    // History can distinguish an explicitly closed panel from a link that restores the saved view.
    params.set("panel", "closed");
  }
}

export default function AssistantsPage() {
  const backendId = useAppSelector(state => state.backends.activeBackendId ?? "local");
  const { data: account } = useGetAccountQuery();
  const [params, setParams] = useSearchParams();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const teamId = params.get("team");
  const creating = params.get("new") === "1";
  const closeCreation = useCallback(() => setParams(previous => {
    const next = new URLSearchParams(previous);
    next.delete("new");
    return next;
  }, { replace: true }), [setParams]);
  useAssistantUpdates(!!teamId);
  if (!account) return null;
  const owner = `${backendId}:${account.id}`;
  return <>
    {teamId
      ? <AssistantTeamWork key={JSON.stringify([backendId, account.id, teamId])} accountId={account.id} teamId={teamId} />
      : <AssistantConversations key={owner} accountId={account.id} backendId={backendId} />}
    {creating && <AssistantProfileForm key={`new-mate:${owner}`} accountId={account.id} onClose={closeCreation}
      onManagePlugins={providerId => navigate(`/plugins?provider=${providerId}`)} onCreated={(id, teamId) => {
        dispatch(setWorkspaceGroupExpanded({ groupKey: assistantTeamGroupKey(backendId, account.id, teamId), expanded: true }));
        navigate(assistantHref(id), { replace: true, state: { createdMateId: id } });
      }} />}
  </>;
}

function AssistantConversations({ accountId, backendId }: { accountId: string; backendId: string }) {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const chatColumnRef = useRef<HTMLDivElement>(null);
  const { currentData: overview, error, isLoading, isFetching, refetch } = useAssistantOverviewQuery(accountId);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { isOpen: previewOpen, ownerKey: previewOwner, hide: hidePreview } = usePreviewPanel();
  const selectedId = params.get("assistant");
  const selected = overview?.assistants.find(a => a.id === selectedId);
  const firstActiveMate = overview?.assistants.find(a => !a.isArchived);
  const accountKey = assistantAccountOwner(backendId, accountId);
  const screenView = useAppSelector(state => state.assistants.screens[accountKey]);
  const savedMate = overview?.assistants.find(a => !a.isArchived && a.id === screenView?.lastActiveMateId);
  const savedPanel = selectedId ? screenView?.panels[selectedId] : undefined;
  const setupWelcome = selected?.isArchived ? undefined : overview?.welcomes?.find(welcome => welcome.assistantId === selectedId &&
    welcome.question?.profileSetup && !welcome.question.profileSetup.saved);
  const requestedRun = params.get("run");
  const runParam = setupWelcome?.runId ?? requestedRun;
  const runId = runParam && runParam !== "new" ? runParam : null;
  const requestedTab = params.get("tab");
  const tab = requestedTab ? ASSISTANT_INFO_TABS.find(option => option.value === requestedTab)?.value ?? "profile" : undefined;
  const lastPanelTab = tab ?? savedPanel?.tab ?? "profile";
  const hasPanelState = params.has("tab") || params.get("panel") === "closed";
  const creating = params.get("new") === "1";
  const emptyRequested = params.get("empty") === "1";
  const createdMateId = (location.state as { createdMateId?: string } | null)?.createdMateId;
  const animateWelcome = selectedId === createdMateId;
  const { currentData: chats, error: chatsError, isFetching: loadingChats, refetch: refetchChats } = useAssistantConversationsQuery({ accountId, id: selectedId ?? "" }, { skip: !selected });
  const ownerKey = assistantConversationOwner(backendId, accountId, selectedId ?? "");
  const savedView = useAppSelector(state => state.assistants.views[ownerKey]);
  const navigateChat = useCallback((id: string, replace = false) => {
    if (!selectedId) return;
    setParams(previous => { const next = new URLSearchParams(previous); next.set("assistant", selectedId); next.set("run", id); return next; }, { replace });
  }, [selectedId, setParams]);
  const openChat = useCallback((id: string) => {
    if (!selectedId) return;
    if (chats) dispatch(visitAssistantConversation({ ownerKey, runId: id, initialIds: chats.map(chat => chat.id) }));
    navigateChat(id);
  }, [dispatch, ownerKey, selectedId, chats, navigateChat]);
  const openAssignmentChat = (id: string, chatId?: string | null) => {
    if (id !== selectedId || !chatId) {
      navigate(assistantHref(id, chatId));
      return;
    }
    if (chatId === runId) return;

    // Keep Assignments visible as the destination chat takes over preview ownership.
    const targetOwner = runOwnerKey(backendId, chatId);
    if (store.getState().preview.byOwner[targetOwner]?.open) {
      dispatch(setPreviewOpen({ ownerKey: targetOwner, open: false }));
    }
    openChat(chatId);
  };
  const visitedRoute = useRef("");
  useEffect(() => {
    if (!selected || !chats || !runParam) return;
    const route = JSON.stringify([ownerKey, runParam]);
    if (visitedRoute.current === route) return;
    visitedRoute.current = route;
    dispatch(visitAssistantConversation({ ownerKey, runId: runParam, initialIds: chats.map(chat => chat.id) }));
  }, [selected, chats, runParam, dispatch, ownerKey]);
  const [archive, archiving] = useArchiveAssistantMutation();
  const { originalArgs: archiveRequest, isLoading: archiveLoading, isSuccess: archiveSucceeded, reset: resetArchive } = archiving;
  const archivingSelected = archiveRequest?.archived === true && archiveRequest.id === selectedId && (archiveLoading || archiveSucceeded);
  const [failure, setFailure] = useState("");
  const activeSelection = useRef<{
    id: string | null; creating: boolean; runId: string | null; chats: typeof chats; navigateChat: typeof navigateChat;
  } | null>(null);
  useLayoutEffect(() => {
    activeSelection.current = { id: selectedId, creating, runId, chats, navigateChat };
    return () => { activeSelection.current = null; };
  }, [chats, creating, navigateChat, runId, selectedId]);
  const onRetiredChat = (retiredRunId: string) => {
    dispatch(closeAssistantConversation({ ownerKey, runId: retiredRunId }));
    const active = activeSelection.current;
    if (active?.id === selectedId && active.runId === retiredRunId) {
      active.navigateChat(active.chats?.find(chat => chat.id !== retiredRunId)?.id ?? "new", true);
    }
  };
  useEffect(() => {
    // Keep the outgoing chat hidden until the route has committed.
    if (archiveSucceeded && archiveRequest?.archived && archiveRequest.id !== selectedId) resetArchive();
  }, [archiveRequest, archiveSucceeded, resetArchive, selectedId]);
  useLayoutEffect(() => {
    if (!selected || !hasPanelState) return;
    dispatch(rememberAssistantScreen({ accountKey, assistantId: selected.id, archived: selected.isArchived,
      panel: { open: !!tab, tab: lastPanelTab } }));
  }, [accountKey, dispatch, hasPanelState, lastPanelTab, selected, tab]);
  useEffect(() => {
    // A refresh can see the new Mate before the wizard has handled the create response.
    if (!overview || creating) return;
    if (!selectedId) {
      const fallback = savedMate ?? firstActiveMate;
      if (!emptyRequested && fallback) setParams({ assistant: fallback.id }, { replace: true });
      return;
    }
    if (!selected) return;
    const nextRun = setupWelcome?.runId ?? (!selected.isArchived && chats && !requestedRun
      ? savedView?.activeRunId ?? chats[0]?.id ?? "new" : requestedRun);
    if (hasPanelState && nextRun === requestedRun) return;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (nextRun && nextRun !== requestedRun) next.set("run", nextRun);
      if (!hasPanelState) writePanelTab(next, savedPanel?.open ? savedPanel.tab : undefined);
      return next;
    }, { replace: true, state: nextRun === requestedRun ? location.state : undefined });
  }, [overview, creating, emptyRequested, savedMate, firstActiveMate, selectedId, selected, chats, requestedRun,
    setupWelcome?.runId, savedView?.activeRunId, hasPanelState, savedPanel, location.state, setParams]);
  const changeTab = useCallback((value?: AssistantInfoTab, replace = false) => setParams(previous => {
    const next = new URLSearchParams(previous);
    writePanelTab(next, value);
    return next;
  }, { replace }), [setParams]);
  const panelRequested = !!selected && !!tab;
  const panelOpen = panelRequested && !previewOpen;
  const chatOwner = selected && (!selected.isArchived || runId) ? composerOwnerKey({
    backendId, assistantId: selected.id, spaceId: selected.spaceId, providerId: selected.providerId, mode: selected.spaceSnapshot.mode,
  }, runId) : previewOwner;
  const panelRequest = panelRequested ? `${selectedId}:${tab}:${chatOwner}` : null;
  const appliedPanelRequest = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!panelRequest) {
      appliedPanelRequest.current = null;
      return;
    }
    // Wait for the selected chat to publish its preview owner. The prior
    // conversation can still own the shell's preview during navigation.
    if (chatOwner !== previewOwner || (!runParam && !selected?.isArchived)) return;
    if (appliedPanelRequest.current !== panelRequest) {
      appliedPanelRequest.current = panelRequest;
      if (previewOpen) hidePreview();
    } else if (previewOpen) {
      changeTab(undefined, true);
    }
  }, [panelRequest, chatOwner, previewOwner, runParam, selected?.isArchived, previewOpen, hidePreview, changeTab]);
  const closeInfoPanel = useCallback(() => {
    changeTab();
    document.getElementById("assistant-profile-trigger")?.focus({ preventScroll: true });
  }, [changeTab]);
  const avatarScope = JSON.stringify([ownerKey, runId]);
  const reportAvatarState = useCallback((state: AssistantAvatarState | undefined) => {
    dispatch(reportAssistantAvatar({ ownerKey, runId, state }));
  }, [dispatch, ownerKey, runId]);
  const { connected, live } = useAssistantAvatarActivity(ownerKey, runId);
  const avatarState = !connected || !selected || selected.isArchived ? "idle" : live ?? overviewAvatarState(overview, selected.id);
  const working = isAvatarWorking(avatarState);
  const toggleInfoPanel = useCallback(() => changeTab(panelOpen ? undefined : lastPanelTab), [changeTab, lastPanelTab, panelOpen]);
  const toggleArchive = async () => {
    if (!selected) return;
    const { id, isArchived } = selected;
    setFailure("");
    try {
      await archive({ accountId, id, archived: !isArchived }).unwrap();
      const active = activeSelection.current;
      if (!isArchived && active?.id === id) {
        setParams(active.creating ? { empty: "1", new: "1" } : { empty: "1" }, { replace: true });
      }
    } catch (e) {
      if (activeSelection.current?.id === id) setFailure(errorText(e));
    }
  };
  return <div className="@container/assistant-layout relative flex h-full min-h-0 overflow-hidden text-primary-900 dark:text-primary-100">
    <AssistantProfileHeader assistant={selected} chatColumnRef={chatColumnRef} working={working} avatarState={avatarState} isPanelOpen={panelOpen} onOpenDetails={toggleInfoPanel} pending={isLoading} />
    <div ref={chatColumnRef} data-assistant-chat-column="" className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-primary dark:bg-primary-950">
    {archivingSelected ? <div role="status" className="flex flex-1 items-center justify-center text-sm text-primary-500">
      Archiving mate…
    </div> : selected ? <>
      {selected.isArchived && !runId ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 text-sm text-primary-500">
          <p>{selected.name} is archived.</p>
          <div className="flex items-center gap-2">
            {!!chats?.length && <Button variant="ghost" onClick={() => changeTab("chats")}>View chats</Button>}
            <Button variant="subtle" disabled={archiving.isLoading} onClick={() => void toggleArchive()}>Restore mate</Button>
          </div>
          {failure && <p role="alert" className="text-danger">{failure}</p>}
        </div>
      ) : runParam ? <>
        <AssistantChat key={avatarScope} assistant={selected} welcome={overview?.welcomes?.find(w => w.assistantId === selected.id && w.runId === runId)}
          animateWelcome={animateWelcome} selectedRunId={runId} onAvatarState={connected ? reportAvatarState : undefined} onOpenDetails={() => changeTab(lastPanelTab)}
          onOpenChats={() => changeTab("chats")} onSelectRun={id => {
            if (selected.isArchived) return;
            if (!id) { openChat("new"); return; }
            if (!runId) dispatch(replaceAssistantConversationDraft({ ownerKey, runId: id }));
            else dispatch(visitAssistantConversation({ ownerKey, runId: id, initialIds: chats?.map(chat => chat.id) ?? [] }));
            navigateChat(id, !runId);
          }} />
        {selected.isArchived && <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-3 text-sm text-primary-500">
          <p>Restore this Mate to send messages.</p>
          <Button variant="subtle" disabled={archiving.isLoading} onClick={() => void toggleArchive()}>Restore mate</Button>
          {failure && <p role="alert" className="text-danger">{failure}</p>}
        </div>}
      </> : <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-primary-500">
        {chatsError ? <>
          <p role="alert" className="text-danger">{errorText(chatsError)}</p>
          <Button variant="ghost" disabled={loadingChats} onClick={() => void refetchChats()}>Retry</Button>
        </> : <p role="status">Loading conversation…</p>}
      </div>}
    </> : <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      {error ? <><p role="alert" className="text-sm text-danger">{errorText(error)}</p><Button variant="ghost" onClick={() => void refetch()}>Retry</Button></> : isLoading || (isFetching && animateWelcome) ? <p className="text-sm text-primary-500">Loading mates…</p> : <>
        {selectedId ? <Bot className="size-8 text-primary-400" aria-hidden /> : (
          <div aria-hidden="true" className="flex items-end gap-3 px-2 py-2 sm:gap-4">
            <AssistantRobotAvatar shape="terminal-amber"
              className="assistant-avatar--floating size-14 -rotate-10 [--avatar-float-delay:-3.2s] sm:size-16" />
            <AssistantRobotAvatar shape="specialist-travel"
              className="assistant-avatar--floating size-18 sm:size-20" />
            <AssistantRobotAvatar shape="metal-silver"
              className="assistant-avatar--floating size-14 rotate-10 [--avatar-float-delay:-1.6s] sm:size-16" />
          </div>
        )}
        <h1 className="text-xl font-medium">{selectedId ? "Mate unavailable" : "Your mates"}</h1>
        <p className="max-w-sm text-sm text-primary-500">{selectedId || firstActiveMate ? "Choose a mate from the sidebar." : "Create a mate, then start a conversation. Your team can share memory and work together."}</p>
        <Button variant="subtle" onClick={() => setParams(previous => {
          const next = new URLSearchParams(previous);
          next.set("new", "1");
          return next;
        })}><Plus className="size-4" />New mate</Button>
      </>}
    </div>}
    </div>
    {/* Let Details release its width as the preview reserves space in MainContent. */}
    {selected && overview && <AssistantInfoPanel key={selected.id} assistant={selected} overview={overview} avatarState={avatarState} isOpen={panelOpen}
      chats={chats} selectedRunId={runId} chatsError={chatsError} onSelectChat={openChat} onRetryChats={() => void refetchChats()}
      onRetiredChat={onRetiredChat}
      tab={lastPanelTab} onTabChange={changeTab} onClose={closeInfoPanel}
      onToggleArchive={toggleArchive} archiving={archiveLoading || archivingSelected} error={failure}
      openAssistant={openAssignmentChat} />}
  </div>;
}
