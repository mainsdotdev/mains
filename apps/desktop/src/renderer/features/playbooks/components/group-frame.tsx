import { useState } from "react";
import type { Node, NodeProps } from "@xyflow/react";
import { PLAYBOOK_GROUP_NAME_LENGTH, type PlaybookAnnotation, type PlaybookGroup, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button, Input } from "@/components/ui";
import { CanvasGroup } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { groupBounds } from "../lib/canvas-geometry";
import { LockBadge } from "./canvas-lock";

export type GroupNode = Node<{
  group: PlaybookGroup;
  active: boolean;
  editable: boolean;
  locked: boolean;
  onRename(name: string): void;
}, "frame">;

export function groupFrame(group: PlaybookGroup, items: Map<string, PlaybookStep | PlaybookAnnotation>,
  active: boolean, editable: boolean, locked: boolean, onRename: (name: string) => void): GroupNode {
  const { left, top, right, bottom } = groupBounds(group.itemIds.map(id => items.get(id)!));
  const width = right - left;
  const height = bottom - top;
  return {
    id: group.id, type: "frame", position: { x: left, y: top }, width, height, measured: { width, height },
    data: { group, active, editable, locked, onRename }, selectable: false, focusable: false, connectable: false,
    draggable: editable && !locked, dragHandle: ".playbook-group-title", zIndex: -1, style: { pointerEvents: "none" },
  };
}

export function GroupFrame({ data: { group, active, editable, locked, onRename } }: NodeProps<GroupNode>) {
  const [name, setName] = useState<string>();
  return <div data-color={group.color ?? "default"} data-active={active}
    className={cn("playbook-group-frame size-full rounded-[22px] border px-3 pt-2",
      active ? "text-primary-900 dark:text-primary-100" : "text-primary-600 dark:text-primary-300")}>
    {name !== undefined && editable ?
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
      <Button type="button" disabled={!editable} aria-label={`Select group ${group.name}`} aria-pressed={active}
        title={locked ? "Locked · Double-click to rename" : "Drag to move group · Double-click to rename"}
        className={cn("playbook-group-title flex h-6 max-w-full items-center gap-1.5 rounded-md px-1.5 text-s font-medium enabled:pointer-events-auto enabled:hover:bg-primary-500/10",
          !locked && "enabled:cursor-grab active:cursor-grabbing")}
        onDoubleClick={() => setName(group.name)}
        onKeyDown={event => { if (event.key === "F2") setName(group.name); }}>
        <CanvasGroup aria-hidden className="size-4 shrink-0 text-[var(--group-color)]" />
        <span className="truncate">{group.name}</span>
        {locked && <LockBadge />}
      </Button>}
  </div>;
}
