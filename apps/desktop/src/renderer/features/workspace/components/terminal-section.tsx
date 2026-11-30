import { lazy, Suspense } from "react";
import { Close, Bash } from "@/components/ui/icons";
import { Body, Button } from "@/components/ui";
import { BOTTOM_TERMINAL_CONTENT_HEIGHT, BOTTOM_TERMINAL_HEIGHT } from "@/lib/layout";

// xterm is only useful after the user opens the terminal. Keeping it behind
// this boundary removes its parser and renderer from normal app startup.
const XtermTerminal = lazy(() =>
  import("./xterm-terminal").then((module) => ({
    default: module.XtermTerminal,
  })),
);

interface TerminalSectionProps {
  id: string;
  rootPath?: string;
  isOpen: boolean;
  panel?: boolean;
  title?: string;
  pendingCommand?: string | null;
  onPendingCommandSent?: () => void;
  onExit?: (exitCode: number) => void;
  onClose?: () => void;
}

export function TerminalSection({
  id,
  rootPath,
  isOpen,
  panel = false,
  title = "Terminal",
  pendingCommand,
  onPendingCommandSent,
  onExit,
  onClose,
}: TerminalSectionProps) {
  const terminalId = `terminal-${id}`;

  return (
    <div
      className="w-full min-w-0 shrink-0 overflow-hidden transition-[height,padding-top] duration-300 ease-out"
      style={{
        height: isOpen ? BOTTOM_TERMINAL_HEIGHT : "0px",
        paddingTop: isOpen ? "0.3125rem" : "0px",
      }}
    >
      <div
        className={`flex flex-col overflow-hidden ${panel ? "rounded-3xl bg-(--glass-fill-surface)" : "rounded-2xl bg-primary dark:bg-primary-950"}`}
        style={{ height: BOTTOM_TERMINAL_CONTENT_HEIGHT }}
      >
        <div className={`flex items-center justify-between pt-3 pb-1 ${panel ? "px-4" : "px-3"}`}>
          <div className="flex items-center gap-1">
            <Bash className="size-4.5 text-primary-500" />
            <Body size="s" tone="faint" weight="normal">
              {title}
            </Body>
          </div>
          {onClose && (
            <Button
              variant="icon"
              tooltip="Close terminal"
              aria-label="Close terminal"
              tooltipPosition="top-left"
              onClick={onClose}
            >
              <Close className="size-4" />
            </Button>
          )}
        </div>
        {isOpen && (
          <div className={`min-h-0 flex-1 ${panel ? "px-4 pb-2" : "px-3"}`}>
            <Suspense fallback={null}>
              <XtermTerminal
                id={terminalId}
                rootPath={rootPath}
                panelBackground={panel}
                pendingCommand={pendingCommand}
                onPendingCommandSent={onPendingCommandSent}
                onExit={onExit}
              />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}
