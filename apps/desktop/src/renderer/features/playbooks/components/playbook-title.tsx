import { useId, useRef, useState } from "react";
import { Button, DropdownMenu, DropdownMenuItem, Input } from "@/components/ui";
import { ChevronLeft, Duplicate, Edit, Playbooks, Plus, Trash } from "@/components/ui/icons";
import { playbookTitleLimit } from "../lib/templates";

const divider = <div role="separator" className="mx-2 my-1.5 border-t border-primary-200/70 dark:border-primary/10" />;
const item = "focus-visible:bg-primary-200/40 dark:focus-visible:bg-primary/10";

interface Props {
  title: string;
  readOnly: boolean;
  busy: boolean;
  active: boolean;
  showGrid: boolean;
  onToggleGrid(): void;
  onBack?(): void;
  onNew(): void;
  onDuplicate?: () => void;
  onRename(title: string | null): void;
  onRemove(): void;
}

export function PlaybookTitle({ title, readOnly, busy, active, showGrid, onToggleGrid, onBack, onNew,
  onDuplicate, onRename, onRemove }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const original = useRef(title);
  const id = useId();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const choose = (action: () => void) => {
    setAnchor(null);
    action();
  };
  const rename = () => {
    input.current?.focus();
    input.current?.select();
  };

  return <div className="flex min-w-0 max-w-92 items-center gap-0.5 text-s font-medium">
    <Button aria-label="Playbook actions" tooltip="Playbook actions" tooltipPosition="bottom-right" aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor ? id : undefined}
      disabled={busy}
      className="flex h-8 shrink-0 items-center justify-center gap-0.5 rounded-[10px] px-1 hover:bg-primary-100 aria-expanded:bg-accent/10 aria-expanded:text-accent dark:hover:bg-primary/10 dark:aria-expanded:bg-accent/15"
      onMouseDown={event => { if (anchor) event.stopPropagation(); }}
      onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}
      onKeyDown={event => {
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        setAnchor(event.currentTarget.getBoundingClientRect());
      }}>
      <Playbooks aria-hidden className="size-4" />
      <ChevronLeft aria-hidden className="size-3 -rotate-90" />
    </Button>
    {readOnly ? <h1 className="truncate px-1" title={title}>{title}</h1> :
      <Input ref={input} variant="bare" aria-label="Playbook name"
        className="h-8 min-w-0 field-sizing-content truncate rounded-[10px] bg-transparent px-1 hover:bg-primary-100 focus:text-clip focus:ring-2 focus:ring-accent focus:ring-inset dark:hover:bg-primary/5"
        maxLength={playbookTitleLimit} placeholder="Untitled playbook" value={title} disabled={busy}
        onFocus={event => {
          original.current = title;
          if (title === "Untitled playbook") event.currentTarget.select();
        }}
        onChange={event => onRename(event.target.value)} onBlur={() => onRename(null)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape" && title !== original.current) onRename(original.current);
          event.currentTarget.blur();
        }} />}
    {anchor && <DropdownMenu id={id} isOpen aria-label="Playbook actions" minWidth={200} scrollable
      position={{ x: anchor.left, y: anchor.bottom + 12, anchorTop: anchor.top }}
      onClose={() => setAnchor(null)}>
      {onBack && <DropdownMenuItem className={item} onClick={() => choose(onBack)}>
        <Playbooks aria-hidden className="size-4" />All playbooks
      </DropdownMenuItem>}
      <DropdownMenuItem className={item} onClick={() => choose(onNew)}>
        <Plus aria-hidden className="size-4" />New playbook
      </DropdownMenuItem>
      {divider}
      {!readOnly && <DropdownMenuItem className={item} onClick={() => choose(rename)}>
        <Edit aria-hidden className="size-4" />Rename
      </DropdownMenuItem>}
      {onDuplicate && <DropdownMenuItem className={item} onClick={() => choose(onDuplicate)}>
        <Duplicate aria-hidden className="size-4" />{readOnly ? "Duplicate version" : "Duplicate"}
      </DropdownMenuItem>}
      <DropdownMenuItem className={item} selected={showGrid} selection="multiple" indicator="checkbox" onClick={() => choose(onToggleGrid)}>
        Show grid
      </DropdownMenuItem>
      {!readOnly && <>
        {divider}
        <DropdownMenuItem className={item} variant="danger" disabled={active} onClick={() => choose(onRemove)}>
          <Trash aria-hidden className="size-4" />Remove
        </DropdownMenuItem>
      </>}
    </DropdownMenu>}
  </div>;
}
