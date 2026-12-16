import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { Button, TabStrip } from "@/components/ui";
import { Playbooks, Plus } from "@/components/ui/icons";
import { BaseTab } from "@/features/workspace/components/base-tab";
import type { PlaybookTab } from "@/lib/redux/slices/playbooksSlice";

const noDrag = { WebkitAppRegion: "no-drag" } as CSSProperties;
const library = { id: "", title: "Playbooks" };

interface Props {
  tabs: PlaybookTab[];
  activeId?: string;
  onSelect(id: string): void;
  onClose(id: string): void;
}

export function PlaybookTabs({ tabs, activeId = "", onSelect, onClose }: Props) {
  // The library is a single temporary picker. It never creates an empty playbook.
  const items = activeId ? tabs : [...tabs, library];
  const focusIndex = Math.max(0, items.findIndex(item => item.id === activeId));
  const previous = useRef(activeId);
  useLayoutEffect(() => {
    if (previous.current !== activeId) {
      document.getElementById(`playbook-tab-${activeId}`)?.focus({ preventScroll: true });
      previous.current = activeId;
    }
  }, [activeId]);
  return (
    <TabStrip activeKey={activeId} role="tablist" aria-label="Playbook tabs" className="mr-6"
      createAction={activeId && <Button variant="icon" onClick={() => onSelect("")}
        aria-label="New playbook tab" tooltip="Open playbooks" tooltipPosition="bottom" style={noDrag}
        className="p-1! rounded-lg hover:bg-primary/5!"><Plus className="size-4.5" /></Button>}
      onKeyDown={event => {
        const target = event.target as HTMLElement;
        if (target.getAttribute("role") !== "tab") return;
        const index = items.findIndex(tab => target.id === `playbook-tab-${tab.id}`);
        if (index < 0) return;
        const next = event.key === "ArrowRight" ? (index + 1) % items.length
          : event.key === "ArrowLeft" ? (index - 1 + items.length) % items.length
          : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
        if (next !== null) {
          event.preventDefault();
          onSelect(items[next].id);
        } else if (event.key === "Delete") {
          event.preventDefault();
          onClose(items[index].id);
        }
      }}>
      {items.map(({ id, title }, index) => <BaseTab key={id} id={`playbook-tab-${id}`}
        role="tab" ariaLabel={title} ariaControls={id === activeId ? "playbook-panel" : undefined}
        tabIndex={index === focusIndex ? 0 : -1}
        isActive={id === activeId} isFirst={index === 0}
        icon={<Playbooks aria-hidden className="size-4" filled={id === activeId} />} label={title} tooltip={title}
        onClick={() => onSelect(id)} closeLabel={`Close ${title} tab`}
        onClose={event => { event.stopPropagation(); onClose(id); }} />)}
    </TabStrip>
  );
}
