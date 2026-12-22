import { useContext, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { EditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import { Muted } from "@/components/ui";
import { ComposerOwnerContext } from "@/hooks/pane-context";
import { isAssistantsRoute } from "@/lib/layout";
import { useGetRunByIdQuery } from "@/lib/redux/api";
import { useArchiveAssistantMutation, useAssistantConversationsQuery, useAssistantOverviewQuery } from "@/lib/redux/api/assistantsApi";
import { useAppSelector } from "@/lib/redux/hooks";
import { assistantChatHref, mateChatKey, type AssistantInfoTab } from "../lib/assistant-navigation";
import { errorText } from "../lib/assistant-ui";
import { overviewAvatarState } from "../lib/assistant-avatar-activity";
import { AssistantChat } from "./assistant-chat";
import { AssistantInfoPanel } from "./assistant-info-panel";
import { AssistantProfileButton } from "./assistant-profile-header";

// The primary Mate uses route history. Each neighbouring chat navigates its
// own profile and conversations without replacing that route.
export function AssistantCompanion({ accountId, assistantId, runId, ownerKey, onTitle, onSelectRun, onClose }: {
  accountId: string;
  assistantId: string;
  runId: string | null;
  ownerKey: string;
  onTitle(title: string): void;
  onSelectRun(id: string | null): void;
  onClose(): void;
}) {
  const host = useContext(EditorToolbarHost);
  const panelId = useId();
  const triggerId = useId();
  const [tab, setTab] = useState<AssistantInfoTab>("profile");
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const backendId = useAppSelector(state => state.backends.activeBackendId);
  const { currentData: overview, isFetching } = useAssistantOverviewQuery(accountId);
  const assistant = overview?.assistants.find(mate => mate.id === assistantId && !mate.isArchived);
  const welcome = overview?.welcomes?.find(item => item.assistantId === assistantId &&
    item.state !== "started" && (!runId || item.runId === runId));
  const selected = runId ?? welcome?.runId ?? null;
  const { currentData: run, isFetching: loadingRun } = useGetRunByIdQuery(selected ?? "", { skip: !selected || !!welcome });
  const { currentData: chats, error, refetch } = useAssistantConversationsQuery({ accountId, id: assistantId }, { skip: !open || !assistant });
  const [archive, archiving] = useArchiveAssistantMutation();
  const [failure, setFailure] = useState("");
  const title = (run?.assistantId === assistantId && run.title?.trim()) || assistant?.name;
  useEffect(() => { if (title) onTitle(title); }, [onTitle, title]);
  useEffect(() => { if (!runId && selected) onSelectRun(selected); }, [onSelectRun, runId, selected]);
  if (!assistant || !overview) return <Muted>{isFetching ? "Opening chat…" : "Mate unavailable"}</Muted>;
  const state = overviewAvatarState(overview, assistantId);
  const show = (value: AssistantInfoTab) => { setTab(value); setOpen(true); };
  const close = () => setOpen(false);
  const select = (id: string) => { onSelectRun(id === "new" ? null : id); close(); };
  // Reuse the draft when a neighbouring Mate becomes the primary chat.
  const composer = isAssistantsRoute(pathname) ? mateChatKey(backendId, assistantId, selected) : ownerKey;
  return <>
    {host && selected && createPortal(<AssistantProfileButton assistant={assistant} avatarState={state} triggerId={triggerId} panelId={panelId}
      isPanelOpen={open} onOpenDetails={() => show(tab)} />, host)}
    <div className={open ? "hidden" : "contents"} inert={open}>
      {selected && !welcome && (!run || run.isArchived || run.assistantId !== assistantId)
        ? <Muted>{loadingRun ? "Opening chat…" : "Chat unavailable"}</Muted>
        : <ComposerOwnerContext.Provider value={composer}>
          <AssistantChat key={composer} assistant={assistant} welcome={welcome} animateWelcome={!!welcome} selectedRunId={selected}
            welcomeName={!selected ? <AssistantProfileButton assistant={assistant} triggerId={triggerId} panelId={panelId}
              isPanelOpen={open} onOpenDetails={() => show(tab)} appearance="welcome" /> : undefined}
            onSelectRun={onSelectRun} onOpenDetails={() => show(tab)} onOpenChats={() => show("chats")} />
        </ComposerOwnerContext.Provider>}
    </div>
    <AssistantInfoPanel id={panelId} triggerId={triggerId} assistant={assistant} overview={overview} avatarState={state} isOpen={open}
      chats={chats} selectedRunId={selected} chatsError={error} onSelectChat={select} onRetryChats={() => void refetch()}
      onRetiredChat={id => { if (id === selected) onSelectRun(chats?.find(chat => chat.id !== id)?.id ?? null); }}
      tab={tab} onTabChange={setTab} onClose={close} archiving={archiving.isLoading} error={failure}
      onToggleArchive={async () => {
        setFailure("");
        try {
          await archive({ accountId, id: assistantId, archived: true }).unwrap();
          onClose();
        } catch (cause) { setFailure(errorText(cause)); }
      }}
      openAssistant={(id, chat) => {
        if (id === assistantId && chat) select(chat);
        else navigate(assistantChatHref(id, chat));
      }} />
  </>;
}
