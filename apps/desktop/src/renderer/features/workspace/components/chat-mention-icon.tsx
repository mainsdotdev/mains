import { Chat } from "@/components/ui/icons";
import { getProviderVariantById } from "@/lib/provider-variants";
import { RunProviderIcons } from "./run-provider-icons";

/** The agent of a mentioned chat, or a plain chat glyph when this build does not know the agent. */
export function ChatMentionIcon({ providerId }: { providerId: string }) {
  const provider = getProviderVariantById(providerId);
  return provider ? <RunProviderIcons small provider={provider} /> : <Chat className="size-3.5 shrink-0" />;
}
