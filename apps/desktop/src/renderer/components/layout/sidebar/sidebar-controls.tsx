import { ChevronLeft, SidebarOpen, SidebarClose } from "@/components/ui/icons";
import { Button } from "@/components/ui";
import { useMeasuredLayoutWidth } from "@/hooks/use-layout-width-vars";
import { useAppNavigation } from "@/hooks/use-app-navigation";
import { useShellHeaderChrome } from "@/hooks/use-shell-header-chrome";
import { SIDEBAR_CONTROLS_WIDTH_VAR } from "@/lib/layout";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";

interface SidebarControlsProps {
  isOpen: boolean;
  showToggle: boolean;
  showHistory: boolean;
  browserExpanded?: boolean;
  onClick: () => void;
}

export function SidebarControls({
  isOpen,
  showToggle,
  showHistory,
  browserExpanded,
  onClick,
}: SidebarControlsProps) {
  const controlsRef = useMeasuredLayoutWidth(SIDEBAR_CONTROLS_WIDTH_VAR);
  const { back, forward } = useAppNavigation();
  const { sidebarToggleLeft, sidebarToggleTop } = useShellHeaderChrome();
  const shortcut = keyboardShortcutLabel(
    useKeyboardShortcutBinding("app.toggleSidebar"),
  );
  const tooltip = `${isOpen ? "Close" : "Open"} sidebar${
    shortcut ? ` (${shortcut})` : ""
  }`;

  return (
    <div
      ref={controlsRef}
      className={`pointer-events-none fixed flex h-(--shell-header-height) items-center gap-1 transition-[left] duration-150 ease-out ${browserExpanded ? "z-10000" : "z-(--z-panel-toggle)"}`}
      style={{
        top: sidebarToggleTop,
        left: sidebarToggleLeft,
      }}
    >
      {/* Keep Back and Forward stationary on pages without a collapsible sidebar. */}
      <div inert={!showToggle} aria-hidden={!showToggle} className={showToggle ? "pointer-events-auto [-webkit-app-region:no-drag]" : "invisible"}>
        <Button
          variant="icon"
          tooltip={tooltip}
          tooltipPosition="bottom"
          onClick={onClick}
          aria-label={isOpen ? "Close sidebar" : "Open sidebar"}
        >
          {isOpen ? (
            <SidebarOpen className="size-4" />
          ) : (
            <SidebarClose className="size-4" />
          )}
        </Button>
      </div>
      {showHistory && (
        <nav aria-label="App history" className="pointer-events-auto flex items-center gap-0.5 [-webkit-app-region:no-drag]">
          <Button variant="icon" aria-label="Go back" tooltip="Go back" tooltipPosition="bottom"
            disabled={!back} onClick={back}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button variant="icon" aria-label="Go forward" tooltip="Go forward" tooltipPosition="bottom"
            disabled={!forward} onClick={forward}>
            <ChevronLeft aria-hidden className="rotate-180" />
          </Button>
        </nav>
      )}
    </div>
  );
}
