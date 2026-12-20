import { useRef, useState, type MouseEvent } from "react";
import { ActionDropdown, Button } from "@/components/ui";
import { Bridge, DeviceLaptop, SidebarFilter } from "@/components/ui/icons";
import type { WorkspaceListSources } from "@/lib/redux/slices/appSettingsSlice";

interface SourceFilterProps {
  sources: WorkspaceListSources;
  onSourceVisibleChange: (
    source: keyof WorkspaceListSources,
    visible: boolean,
  ) => void;
}

export function SourceFilterButton({
  sources,
  onSourceVisibleChange,
}: SourceFilterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const sourcesFiltered = !sources.local || !sources.bridge;

  const handleClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      setPosition({
        x: Math.min(rect.left, window.innerWidth - 180),
        y: rect.bottom,
      });
    }
    setIsOpen(!isOpen);
  };

  return (
    <>
      <Button
        variant="filter"
        ref={buttonRef}
        tooltip="Filter chats"
        tooltipPosition="top"
        aria-label="Filter chats"
        onClick={handleClick}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={
          isOpen || sourcesFiltered
            ? "bg-shell-selection text-primary-900 dark:text-primary-100 enabled:hover:bg-shell-selection enabled:active:bg-shell-selection"
            : undefined
        }
      >
        <SidebarFilter className="w-3.5 h-3.5 transition-colors" />
      </Button>
      {isOpen && <ActionDropdown label="Chat filters" position={position} triggerRef={buttonRef}
        onClose={() => setIsOpen(false)} aboveBrowser minWidth={160} items={[
          { label: "Sources", symbol: "line.3.horizontal.decrease.circle", submenu: [
            { label: "Local", symbol: "laptopcomputer", icon: <DeviceLaptop className="size-3.5 shrink-0" />,
              multiple: true, selected: sources.local, onSelect: () => onSourceVisibleChange("local", !sources.local) },
            { label: "Bridge", symbol: "network", icon: <Bridge className="size-3.75 shrink-0" />,
              multiple: true, selected: sources.bridge, onSelect: () => onSourceVisibleChange("bridge", !sources.bridge) },
          ] },
        ]} />}
    </>
  );
}
