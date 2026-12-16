import { useState } from "react";
import type { Node, NodeProps } from "@xyflow/react";
import { PLAYBOOK_GROUP_NAME_LENGTH, type PlaybookAnnotation, type PlaybookGroup, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button, Input } from "@/components/ui";
import { CanvasGroup } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { canvasBounds } from "../lib/canvas-geometry";

export type GroupNode = Node<{
  group: PlaybookGroup;
  active: boolean;
  onRename(name: string): void;
}, "frame">;

export function groupFrame(group: PlaybookGroup, items: Map<string, PlaybookStep | PlaybookAnnotation>,
  active: boolean, editable: boolean, onRename: (name: string) => void): GroupNode {
  const bounds = canvasBounds(group.itemIds.map(id => items.get(id)!));
  const x = bounds.left - 20;
  const y = bounds.top - 44;
  const width = Math.max(144, bounds.right - x + 20);
  const height = bounds.bottom - y + 20;
  return {
    id: group.id, type: "frame", position: { x, y }, width, height, measured: { width, height },
    data: { group, active, onRename }, selectable: false, focusable: false, connectable: false,
    draggable: editable, dragHandle: ".playbook-group-title", zIndex: -1, style: { pointerEvents: "none" },
  };
}

export function GroupFrame({ data: { group, active, onRename }, draggable }: NodeProps<GroupNode>) {
  const [name, setName] = useState<string>();
  return <div data-color={group.color ?? "default"} data-active={active}
    className={cn("playbook-group-frame size-full rounded-[22px] border px-3 pt-2",
      active ? "text-primary-900 dark:text-primary-100" : "text-primary-600 dark:text-primary-300")}>
    {name !== undefined && draggable ?
      <Input variant="bare" className="nodrag nopan pointer-events-auto h-6 w-full max-w-72 rounded-md bg-primary px-2 text-s font-medium outline-1 outline-accent dark:bg-primary-900"
        aria-label="Group name" autoFocus maxLength={PLAYBOOK_GROUP_NAME_LENGTH} value={name}
        onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)}
        onClick={event => event.stopPropagation()}
        onBlur={() => {
          if (name.trim() && name.trim() !== group.name) onRename(name.trim());
          setName(undefined);
        }}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setName(undefined);
        }} /> :
      <Button type="button" disabled={!draggable} aria-label={`Select group ${group.name}`} aria-pressed={active}
        title="Drag to move group · Double-click to rename"
        className="playbook-group-title flex h-6 max-w-full items-center gap-1.5 rounded-md px-1.5 text-s font-medium enabled:pointer-events-auto enabled:cursor-grab enabled:hover:bg-primary-500/10 active:cursor-grabbing"
        onDoubleClick={() => setName(group.name)}
        onKeyDown={event => { if (event.key === "F2") setName(group.name); }}>
        <CanvasGroup aria-hidden className="size-4 shrink-0 text-[var(--group-color)]" />
        <span className="truncate">{group.name}</span>
      </Button>}
  </div>;
}
