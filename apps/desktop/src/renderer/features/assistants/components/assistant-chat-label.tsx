import type { AssistantConversation } from "@mains/contracts/assistants";
import { Text } from "@/components/ui";
import { formatAbsoluteDate, formatCompactRelativeDate } from "@/lib/format-date";

export function assistantChatTitle(chat: AssistantConversation) {
  return chat.title?.trim() || chat.goal?.split("\n")[0].trim() || "New conversation";
}

export function assistantChatTime(chat: AssistantConversation) {
  const elapsed = formatCompactRelativeDate(chat.updatedAt ?? chat.createdAt);
  return elapsed ? elapsed === "now" ? "just now" : `${elapsed} ago` : undefined;
}

export function AssistantChatLabel({ chat }: { chat: AssistantConversation }) {
  const title = assistantChatTitle(chat);
  const updatedAt = chat.updatedAt ?? chat.createdAt;
  const elapsed = assistantChatTime(chat);
  return <>
    <Text as="span" size="s" weight="medium" className="min-w-0 flex-1 truncate" title={title}>{title}</Text>
    {elapsed && <time className="shrink-0 text-xs font-normal whitespace-nowrap text-primary-500 tabular-nums"
      dateTime={new Date(updatedAt).toISOString()} title={`Last activity: ${formatAbsoluteDate(updatedAt)}`}>
      {elapsed}
    </time>}
  </>;
}
