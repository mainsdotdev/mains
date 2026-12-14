import { useRef, useState } from "react";
import type { AssistantAssignment, AssistantConversation } from "@mains/contracts/assistants";
import { AsciiSpinner, Button, DropdownMenu, DropdownMenuItem, Input, Modal, ModalHeader, Text, toast } from "@/components/ui";
import { Archive, Edit, Option, Trash } from "@/components/ui/icons";
import DeleteConfirmationModal from "@/components/layout/sidebar/delete-confirmation-modal";
import { useArchiveRunMutation, useDeleteRunMutation, useUpdateRunMutation } from "@/lib/redux/api";
import { getTransport } from "@/lib/transport";
import { errorText } from "../lib/assistant-ui";
import { AssistantChatLabel, assistantChatTitle } from "./assistant-chat-label";
import { AssistantPanelEmptyState, AssistantPanelSection } from "./assistant-panel-section";

const MENU_WIDTH = 160;

type ChatDialog = { kind: "rename" | "delete"; chat: AssistantConversation };

export function AssistantChatsPanel({ chats, selectedRunId, error, disabled, welcomeRunId, assignments, onSelect, onRetry, onRetired }: {
  chats?: AssistantConversation[];
  selectedRunId: string | null;
  error?: unknown;
  disabled: boolean;
  welcomeRunId?: string;
  assignments: AssistantAssignment[];
  onSelect(runId: string): void;
  onRetry(): void;
  onRetired(runId: string): void;
}) {
  const [updateRun] = useUpdateRunMutation();
  const [archiveRun] = useArchiveRunMutation();
  const [deleteRun] = useDeleteRunMutation();
  const [menu, setMenu] = useState<{ runId: string; x: number; y: number; anchorTop: number } | null>(null);
  const [dialog, setDialog] = useState<ChatDialog | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const newChat = useRef<HTMLButtonElement>(null);
  const menuChat = menu && chats?.find(chat => chat.id === menu.runId);
  const canManage = (chat: AssistantConversation) => !disabled && chat.id !== welcomeRunId;
  const retirementBlock = (chat: AssistantConversation): string | undefined => {
    if (chat.status === "running" || chat.status === "queued") return "Stop the active response first.";
    if (assignments.some(task => (task.fromRunId === chat.id || task.workerRunId === chat.id)
      && task.status !== "completed" && task.status !== "failed" && task.status !== "canceled")) {
      return "Finish or cancel the linked assignment first.";
    }
    return undefined;
  };
  const menuBlock = menuChat ? retirementBlock(menuChat) : undefined;
  const closeDialog = () => { if (!pendingRef.current) setDialog(null); };

  async function changeChat(chat: AssistantConversation, action: "rename" | "archive" | "delete") {
    if (pendingRef.current || !canManage(chat)) return;
    const current = chats?.find(item => item.id === chat.id);
    if (!current) { setDialog(null); toast.error("This chat is no longer in Recent chats."); return; }
    const title = draftTitle.trim();
    if (action === "rename" && (!title || title === assistantChatTitle(current))) return;
    const blocked = action === "rename" ? undefined : retirementBlock(current);
    if (blocked) { toast.error(blocked); return; }
    const transport = getTransport();
    pendingRef.current = true;
    setPending(true);
    try {
      if (action === "rename") await updateRun({ id: chat.id, payload: { title } }).unwrap();
      else if (action === "archive") await archiveRun(chat.id).unwrap();
      else await deleteRun(chat.id).unwrap();
      if (getTransport() !== transport) return;
      setDialog(null);
      if (action !== "rename") {
        const focused = document.activeElement;
        if (action === "delete" || focused === trigger.current || focused === document.body) newChat.current?.focus({ preventScroll: true });
        onRetired(chat.id);
      }
      if (action === "archive") toast.success("Chat archived. Restore it from Settings → Archive → Runs.");
    } catch (cause) {
      if (getTransport() === transport) toast.error(errorText(cause));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  return <><AssistantPanelSection heading="Recent chats" actionRef={newChat} action={{ label: "New chat", disabled, onClick: () => onSelect("new") }}>
    {!!error && <div role="alert" className="rounded-2xl glass-card p-4">
      <p className="text-sm text-danger">{errorText(error)}</p>
      <Button variant="ghost" className="mt-2" onClick={onRetry}>Retry</Button>
    </div>}
    {!chats && !error && <div role="status" className="flex items-center gap-2 py-6 text-sm text-primary-600 dark:text-primary-400"><AsciiSpinner variant="inherit" />Loading chats…</div>}
    {chats?.length === 0 && !error && <AssistantPanelEmptyState>No conversations yet.</AssistantPanelEmptyState>}
    {!!chats?.length && <ul aria-label="Mate chats" className="space-y-1">
      {chats.map(chat => {
        const active = chat.id === selectedRunId;
        return <li key={chat.id} className={`flex min-w-0 items-center rounded-xl ${active ? "glass-outline-soft glass-outline bg-shell-selection" : "hover:bg-primary/50 dark:hover:bg-primary/5"}`}>
          <Button variant="bare" aria-current={active ? "page" : undefined} onClick={() => onSelect(chat.id)}
            className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-xl px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50">
            <AssistantChatLabel chat={chat} />
          </Button>
          {canManage(chat) && <Button variant="icon" iconSize="sm" className="mr-2"
            aria-label={`Chat options for ${assistantChatTitle(chat)}`} aria-haspopup="menu"
            aria-expanded={menuChat?.id === chat.id} disabled={pending}
            onMouseDown={event => { if (menu?.runId === chat.id) event.stopPropagation(); }}
            onClick={event => {
              if (menu?.runId === chat.id) { setMenu(null); return; }
              trigger.current = event.currentTarget;
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ runId: chat.id, x: rect.right - MENU_WIDTH, y: rect.bottom + 4, anchorTop: rect.top - 4 });
            }}>
            <Option className="size-4" aria-hidden="true" />
          </Button>}
        </li>;
      })}
    </ul>}
    {chats && chats.length >= 100 && <p className="text-xs text-primary-500">Showing the 100 most recently active chats.</p>}
  </AssistantPanelSection>
  {menu && menuChat && canManage(menuChat) && <DropdownMenu isOpen position={menu} minWidth={MENU_WIDTH}
    aria-label="Chat actions" onClose={() => setMenu(null)}>
    <DropdownMenuItem onClick={() => {
      setMenu(null);
      setDraftTitle(assistantChatTitle(menuChat));
      setDialog({ kind: "rename", chat: menuChat });
    }}><Edit aria-hidden="true" className="size-3.5" />Rename</DropdownMenuItem>
    <DropdownMenuItem disabled={!!menuBlock} onClick={() => {
      setMenu(null);
      void changeChat(menuChat, "archive");
    }}><Archive aria-hidden="true" className="size-3.5" />Archive</DropdownMenuItem>
    <DropdownMenuItem variant="danger" disabled={!!menuBlock} onClick={() => {
      setMenu(null);
      setDialog({ kind: "delete", chat: menuChat });
    }}><Trash aria-hidden="true" className="size-3.5" />Delete</DropdownMenuItem>
    {menuBlock && <Text size="xs" tone="muted" className="max-w-44 px-2 py-1">{menuBlock}</Text>}
  </DropdownMenu>}
  {dialog?.kind === "rename" && <Modal isOpen onClose={closeDialog} closeOnEscape={!pending} closeOnBackdrop={!pending}
    initialFocusRef={titleInput} returnFocusRef={trigger} aria-label="Rename chat" className="w-full max-w-sm">
    <ModalHeader onClose={closeDialog}><Text as="h2" weight="semibold">Rename chat</Text></ModalHeader>
    <form className="flex flex-col gap-3 px-6 pb-5" onSubmit={event => {
      event.preventDefault();
      void changeChat(dialog.chat, "rename");
    }}>
      <Input ref={titleInput} value={draftTitle} aria-label="Chat title" disabled={pending}
        onFocus={event => event.currentTarget.select()} onChange={event => setDraftTitle(event.target.value)} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={pending} onClick={closeDialog}>Cancel</Button>
        <Button type="submit" variant="primary" isLoading={pending}
          disabled={!draftTitle.trim() || draftTitle.trim() === assistantChatTitle(dialog.chat)}>Save</Button>
      </div>
    </form>
  </Modal>}
  {dialog?.kind === "delete" && <DeleteConfirmationModal isOpen isDeleting={pending} returnFocusRef={trigger}
    title={`Delete ${assistantChatTitle(dialog.chat)}?`}
    description="This permanently deletes the chat and its messages. Archive keeps it recoverable from Settings → Archive → Runs."
    onConfirm={() => void changeChat(dialog.chat, "delete")} onCancel={closeDialog} />}
  </>;
}
