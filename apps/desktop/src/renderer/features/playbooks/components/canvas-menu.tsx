import { Fragment } from "react";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSub } from "@/components/ui";
import { CanvasAlignCenter, CanvasAlignLeft, CanvasDistribute, CanvasFit, CanvasGroup, CanvasUngroup, Clipboard, Duplicate, Lock, Notes, Trash, Unlock } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { getRuntimeOS } from "../../../../shared/runtime-platform";
import type { CanvasPoint } from "../lib/canvas-copy";
import type { SelectionAlignment } from "../lib/canvas-alignment";
import type { GroupAction } from "../lib/canvas-groups";
import type { LockAction } from "./canvas-lock";

const mac = getRuntimeOS() === "darwin";
const modifier = mac ? "Command" : "Control";
const row = "focus-visible:bg-primary-200/40 dark:focus-visible:bg-primary/10";
const separator = "mx-2 my-1.5 border-t border-primary-200/70 dark:border-primary/10";

const alignmentChoices = [
  ["left", "Align left", CanvasAlignLeft],
  ["center", "Align horizontal centers", CanvasAlignCenter],
  ["right", "Align right", CanvasAlignLeft, "-scale-x-100"],
  ["top", "Align top", CanvasAlignLeft, "rotate-90"],
  ["middle", "Align vertical centers", CanvasAlignCenter, "rotate-90"],
  ["bottom", "Align bottom", CanvasAlignLeft, "-rotate-90"],
  ["horizontal", "Distribute horizontally", CanvasDistribute],
  ["vertical", "Distribute vertically", CanvasDistribute, "rotate-90"],
] as const;

export function AlignmentMenuItems({ alignment, onClose }: { alignment: SelectionAlignment; onClose(): void }) {
  return <>
    {alignmentChoices.map(([action, label, Icon, transform]) => <Fragment key={action}>
      {(action === "top" || action === "horizontal") && <div role="separator" className={separator} />}
      <DropdownMenuItem className={cn(row, "whitespace-nowrap")}
        disabled={!alignment.canDistribute && (action === "horizontal" || action === "vertical")}
        onClick={() => { onClose(); alignment.run(action); }}>
        <Icon aria-hidden className={cn("size-4 shrink-0", transform)} />{label}
      </DropdownMenuItem>
    </Fragment>)}
    {!alignment.canDistribute && <p className="max-w-52 px-2 py-1 text-xs text-primary-600 dark:text-primary-400">
      Select at least 3 items. Each group counts as one.
    </p>}
  </>;
}

function Shortcut({ binding }: { binding: string }) {
  const label = binding === "Delete" ? (mac ? "⌫" : "Delete") : keyboardShortcutLabel(modifier + "+" + binding);
  return <kbd aria-hidden className="ml-auto font-sans text-xs text-primary-500">{label}</kbd>;
}

export type MenuTarget = { position: CanvasPoint } & ({ ids: string[] } | { point: CanvasPoint });

interface Props extends LockAction {
  canRemove: boolean;
  target: MenuTarget;
  grouping?: GroupAction;
  alignment?: SelectionAlignment;
  empty: boolean;
  onClose(): void;
  onCopy(ids: string[]): void;
  onDuplicate(ids: string[]): void;
  onRemove(ids: string[]): void;
  onPaste?(point: CanvasPoint): void;
  onFit(): void;
}

export function CanvasMenu({ target, grouping, alignment, locked, onToggleLock, canRemove, empty, onClose, onCopy, onDuplicate, onRemove, onPaste, onFit }: Props) {
  const GroupIcon = grouping?.label === "Ungroup" ? CanvasUngroup : CanvasGroup;
  const LockIcon = locked ? Unlock : Lock;
  return <DropdownMenu isOpen aria-label={"ids" in target ? "Item actions" : "Canvas actions"}
    position={target.position} className={"ids" in target && alignment ? "w-52" : "w-48"} onClose={onClose}>
    {"ids" in target ? <>
      {alignment && <DropdownMenuSub className={row} label={<><CanvasAlignLeft aria-hidden className="size-4" />Align &amp; distribute</>}>
        <AlignmentMenuItems alignment={alignment} onClose={onClose} />
      </DropdownMenuSub>}
      {grouping && <DropdownMenuItem className={row} onClick={() => { onClose(); grouping.run(); }}>
        <GroupIcon aria-hidden className="size-4" />{grouping.label}<Shortcut binding={grouping.shortcut} />
      </DropdownMenuItem>}
      <DropdownMenuItem className={row} onClick={() => { onClose(); onCopy(target.ids); }}>
        <Clipboard aria-hidden className="size-4" />Copy<Shortcut binding="C" />
      </DropdownMenuItem>
      <DropdownMenuItem className={row} onClick={() => { onClose(); onDuplicate(target.ids); }}>
        <Duplicate aria-hidden className="size-4" />Duplicate<Shortcut binding="D" />
      </DropdownMenuItem>
      <DropdownMenuItem className={row} onClick={() => { onClose(); onToggleLock(); }}>
        <LockIcon aria-hidden className="size-4" />{locked ? "Unlock" : "Lock"}
      </DropdownMenuItem>
      <div role="separator" className={separator} />
      <DropdownMenuItem variant="danger" className={row} disabled={!canRemove} onClick={() => { onClose(); onRemove(target.ids); }}>
        <Trash aria-hidden className="size-4" />Remove<Shortcut binding="Delete" />
      </DropdownMenuItem>
      {!canRemove && !locked && <p className="px-2 py-1 text-xs text-primary-500">Unlock the paired step first.</p>}
    </> : <>
      <DropdownMenuItem className={row} disabled={!onPaste} onClick={() => { onClose(); onPaste?.(target.point); }}>
        <Notes aria-hidden className="size-4" />Paste<Shortcut binding="V" />
      </DropdownMenuItem>
      <DropdownMenuItem className={row} disabled={empty} onClick={() => { onClose(); onFit(); }}>
        <CanvasFit aria-hidden className="size-4" />Fit to view
      </DropdownMenuItem>
    </>}
  </DropdownMenu>;
}
