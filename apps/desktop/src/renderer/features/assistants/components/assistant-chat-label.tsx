import type { AssistantConversation } from "@mains/contracts/assistants";
import { Text } from "@/components/ui";
import { formatAbsoluteDate, formatCompactRelativeDate } from "@/lib/format-date";

export function AssistantChatLabel({ chat }: { chat: AssistantConversation }) {
  const title = chat.title?.trim() || chat.goal?.split("\n")[0].trim() || "New conversation";
  const updatedAt = chat.updatedAt ?? chat.createdAt;
  const elapsed = formatCompactRelativeDate(updatedAt);
  return <>
    <Text as="span" size="s" weight="medium" className="min-w-0 flex-1 truncate" title={title}>{title}</Text>
    {elapsed && <time className="shrink-0 text-xs font-normal whitespace-nowrap text-primary-500 tabular-nums"
      dateTime={new Date(updatedAt).toISOString()} title={`Last activity: ${formatAbsoluteDate(updatedAt)}`}>
      {elapsed === "now" ? "just now" : `${elapsed} ago`}
    </time>}
  </>;
}
