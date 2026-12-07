import { useSyncExternalStore } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { useGetProviderByIdQuery } from "@/lib/redux/api/providersApi";
import { useGetRunFollowUpSuggestionQuery, type RunTurnRef } from "@/lib/redux/api/runsApi";
import { useKeyboardShortcut, useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { PromptSuggestionChips, type PromptSuggestion } from "./prompt-suggestion-chips";

export interface FollowUpAnchor {
  element: HTMLDivElement;
  runId: string;
  suggestions?: PromptSuggestion[];
}

function subscribeToVisibility(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

export function FollowUpSuggestion({ source, providerId, mateBubble, sendDisabled, shortcutEnabled, selectEditsDraft, onSend, onEdit }: {
  source: RunTurnRef | { suggestions: PromptSuggestion[] };
  providerId: string;
  mateBubble: boolean;
  sendDisabled: boolean;
  shortcutEnabled: boolean;
  selectEditsDraft: boolean;
  onSend: (text: string) => void;
  onEdit: (text: string) => void;
}) {
  const visible = useSyncExternalStore(subscribeToVisibility, () => !document.hidden);
  const sampleTurn = "turnId" in source ? source : null;
  const { currentData: provider } = useGetProviderByIdQuery(PROVIDER_IDS.codex, { skip: !sampleTurn });
  const sampleEnabled = visible && sampleTurn && provider?.isEnabled && provider.config?.followUpSuggestions !== false;
  const { currentData: sampledPrompt } = useGetRunFollowUpSuggestionQuery(sampleTurn ?? skipToken, {
    skip: !sampleEnabled,
    refetchOnFocus: false,
    refetchOnReconnect: false,
  });
  const suggestions = "suggestions" in source ? source.suggestions
    : sampleEnabled && sampledPrompt ? [{ prompt: sampledPrompt }] : [];
  const latestPrompt = suggestions.at(-1)?.prompt;
  const canUseShortcut = visible && shortcutEnabled && !sendDisabled;
  const sendLatest = () => {
    if (canUseShortcut && latestPrompt) onSend(latestPrompt);
  };
  useKeyboardShortcut("composer.sendFollowUp", sendLatest, { enabled: canUseShortcut && !!latestPrompt, allowInEditable: true });
  const shortcutLabel = keyboardShortcutLabel(useKeyboardShortcutBinding("composer.sendFollowUp"));

  return (
    <PromptSuggestionChips
      suggestions={suggestions}
      providerId={providerId}
      mateBubble={mateBubble}
      onSelect={selectEditsDraft ? onEdit : onSend}
      onEdit={onEdit}
      shortcutLabel={shortcutEnabled ? shortcutLabel : undefined}
      disabled={!selectEditsDraft && sendDisabled}
    />
  );
}
