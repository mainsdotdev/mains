import type { Assistant } from "@mains/contracts/assistants";
import { ActionDropdown, AsciiSpinner, DropdownMenuItem, type DropdownAction } from "@/components/ui";
import { AssistantSteps, Plus } from "@/components/ui/icons";
import { useAssistantConversationsQuery } from "@/lib/redux/api/assistantsApi";
import { errorText } from "../lib/assistant-ui";
import { AssistantChatLabel, assistantChatTime, assistantChatTitle } from "./assistant-chat-label";

const itemClass = "text-left focus-visible:ring-2 focus-visible:ring-accent/50";

export function AssistantChatsMenu({ id, assistant, anchor, selectedRunId, setupRunId, focus, onClose, onSelect, onMouseEnter, onMouseLeave }: {
  id: string;
  assistant: Assistant;
  anchor: DOMRect;
  selectedRunId: string | null;
  setupRunId?: string;
  focus: boolean;
  onClose(): void;
  onSelect(runId: string): void;
  onMouseEnter(): void;
  onMouseLeave(): void;
}) {
  const { currentData: chats, error, refetch } = useAssistantConversationsQuery({ accountId: assistant.accountId, id: assistant.id });
  const ActionIcon = setupRunId ? AssistantSteps : Plus;
  const items: DropdownAction[] = [
    { label: setupRunId ? "Finish setup" : "New chat", symbol: setupRunId ? "person.crop.circle" : "plus",
      onSelect: () => onSelect(setupRunId ?? "new") },
    { separator: true },
  ];
  if (error) items.push({ label: errorText(error), disabled: true },
    { label: "Retry", symbol: "arrow.clockwise", onSelect: () => void refetch() });
  else if (!chats?.length) items.push({ label: "No conversations yet.", disabled: true });
  // AppKit puts checkbox state in a separate gutter. Keep the checkmark
  // in the same image column as New chat's plus, including on two-line rows.
  for (const chat of chats ?? []) {
    items.push({ label: assistantChatTitle(chat), symbol: chat.id === selectedRunId ? "checkmark" : "bubble.left",
      sublabel: assistantChatTime(chat),
      onSelect: () => onSelect(chat.id) });
  }
  return <ActionDropdown id={id} label={`Chats for ${assistant.name}`} position={{ sideAnchor: anchor }}
    items={items} loading={!chats && !error} aboveBrowser
    className="w-72 border border-primary-200/60 shadow-lg dark:border-primary-800/80" surface="solid" scrollable maxHeight={360} initialFocus={focus ? "first" : "none"}
    onClose={onClose} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
    <DropdownMenuItem className={`${itemClass} font-medium text-primary-900 dark:text-primary-100`} onClick={() => onSelect(setupRunId ?? "new")}>
      <ActionIcon aria-hidden="true" className="size-4 shrink-0" />
      {setupRunId ? "Finish setup" : "New chat"}
    </DropdownMenuItem>
    <div role="separator" className="mx-2 my-1.5 border-t border-primary-200/70 dark:border-primary-800" />
    {!!error && <>
      <p role="alert" className="px-2 py-1.5 text-xs text-danger">{errorText(error)}</p>
      <DropdownMenuItem className={itemClass} onClick={() => void refetch()}>Retry</DropdownMenuItem>
    </>}
    {!chats && !error && <div role="status" className="flex items-center gap-2 px-2 py-2 text-xs text-primary-500">
      <AsciiSpinner variant="inherit" />Loading chats…
    </div>}
    {chats?.length === 0 && !error && <p className="px-2 py-2 text-xs text-primary-500">No conversations yet.</p>}
    {chats?.map(chat => <DropdownMenuItem key={chat.id} selected={chat.id === selectedRunId}
      className={itemClass} onClick={() => onSelect(chat.id)}>
      <AssistantChatLabel chat={chat} />
    </DropdownMenuItem>)}
  </ActionDropdown>;
}
