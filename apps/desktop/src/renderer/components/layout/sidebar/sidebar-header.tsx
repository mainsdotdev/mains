import { useSyncExternalStore } from "react";
import { Button, Text } from "@/components/ui";
import { Search } from "@/components/ui/icons";
import { SpaceModePicker } from "@/features/workspace/components/space-mode-picker";
import type { ModeId } from "../../../../shared/modes";
import {
  getCommandMenuOpen,
  requestCommandMenu,
  subscribeCommandMenuOpen,
} from "@/features/command-menu/command-menu-bridge";
import { useWaitingChatCount } from "@/features/workspace/hooks/use-waiting-chats";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";

interface SidebarHeaderProps {
  mode?: ModeId;
  providerIds?: string[];
  onModeChange: (mode: ModeId) => void;
}

export function SidebarHeader({
  mode,
  providerIds,
  onModeChange,
}: SidebarHeaderProps) {
  const commandMenuShortcut = keyboardShortcutLabel(
    useKeyboardShortcutBinding("app.commandMenu"),
  );
  const commandMenuOpen = useSyncExternalStore(
    subscribeCommandMenuOpen,
    getCommandMenuOpen,
  );
  const waitingCount = useWaitingChatCount();
  const waiting = waitingCount > 0 && `${waitingCount} ${waitingCount === 1 ? "chat needs" : "chats need"} you`;
  return (
    <div className="flex w-full items-center gap-1">
      <Text as="h2" size="base" weight="medium" className="shrink-0 px-2 font-sf-expanded">
        Mains
      </Text>
      <div className="@container flex min-w-0 flex-1 items-center">
        {mode && (
          <SpaceModePicker
            value={mode}
            providerIds={providerIds}
            onChange={onModeChange}
          />
        )}
      </div>
      <Button
        variant="bare"
        onClick={requestCommandMenu}
        tooltip={waiting ? `Search Mains · ${waiting}` : "Search Mains"}
        tooltipShortcut={commandMenuShortcut}
        tooltipPosition="bottom"
        aria-label={waiting ? `Search Mains, ${waiting}` : "Search Mains"}
        aria-haspopup="dialog"
        aria-expanded={commandMenuOpen}
        className={`relative flex size-8 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:ring-2 focus-visible:ring-accent/40 ${
          commandMenuOpen
            ? "bg-primary-200/90 text-primary-900 dark:bg-primary-800/80 dark:text-primary-50"
            : "text-primary-600 hover:bg-primary-300/20 dark:text-primary-400 dark:hover:bg-primary/10"
        }`}
      >
        <Search aria-hidden="true" className="size-4" filled={commandMenuOpen} />
        {waiting && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-warning" />}
      </Button>
    </div>
  );
}
