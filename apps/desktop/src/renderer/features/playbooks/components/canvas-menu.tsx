import { DropdownMenu, DropdownMenuItem } from "@/components/ui";
import { CanvasFit, CanvasGroup, CanvasUngroup, Clipboard, Duplicate, Notes, Trash } from "@/components/ui/icons";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { getRuntimeOS } from "../../../../shared/runtime-platform";
import type { CanvasPoint } from "../lib/canvas-copy";
import type { GroupAction } from "../lib/canvas-groups";

const mac = getRuntimeOS() === "darwin";
const modifier = mac ? "Command" : "Control";
const row = "focus-visible:bg-primary-200/40 dark:focus-visible:bg-primary/10";

function Shortcut({ binding }: { binding: string }) {
  const label = binding === "Delete" ? (mac ? "⌫" : "Delete") : keyboardShortcutLabel(modifier + "+" + binding);
  return <kbd aria-hidden className="ml-auto font-sans text-xs text-primary-500">{label}</kbd>;
}

export type MenuTarget = { position: CanvasPoint } & ({ ids: string[] } | { point: CanvasPoint });

interface Props {
  target: MenuTarget;
  grouping?: GroupAction;
  empty: boolean;
  onClose(): void;
  onCopy(ids: string[]): void;
  onDuplicate(ids: string[]): void;
  onRemove(ids: string[]): void;
  onPaste?(point: CanvasPoint): void;
  onFit(): void;
}

export function CanvasMenu({ target, grouping, empty, onClose, onCopy, onDuplicate, onRemove, onPaste, onFit }: Props) {
  const GroupIcon = grouping?.label === "Ungroup" ? CanvasUngroup : CanvasGroup;
  return <DropdownMenu isOpen aria-label={"ids" in target ? "Item actions" : "Canvas actions"}
    position={target.position} className="w-48" onClose={onClose}>
    {"ids" in target ? <>
      {grouping && <DropdownMenuItem className={row} onClick={() => { onClose(); grouping.run(); }}>
        <GroupIcon aria-hidden className="size-4" />{grouping.label}<Shortcut binding={grouping.shortcut} />
      </DropdownMenuItem>}
      <DropdownMenuItem className={row} onClick={() => { onClose(); onCopy(target.ids); }}>
        <Clipboard aria-hidden className="size-4" />Copy<Shortcut binding="C" />
      </DropdownMenuItem>
      <DropdownMenuItem className={row} onClick={() => { onClose(); onDuplicate(target.ids); }}>
        <Duplicate aria-hidden className="size-4" />Duplicate<Shortcut binding="D" />
      </DropdownMenuItem>
      <div role="separator" className="mx-2 my-1.5 border-t border-primary-200/70 dark:border-primary/10" />
      <DropdownMenuItem variant="danger" className={row} onClick={() => { onClose(); onRemove(target.ids); }}>
        <Trash aria-hidden className="size-4" />Remove<Shortcut binding="Delete" />
      </DropdownMenuItem>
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
