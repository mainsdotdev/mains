import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { playbookInProgress, type PlaybookSummary } from "@mains/contracts/playbooks";
import { Button, DropdownMenu, DropdownMenuItem } from "@/components/ui";
import { Clock, Duplicate, Edit, Ellipsis, Playbooks, Trash } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { needsPlaybookReview, playbookHref } from "../lib/navigation";
import { timeLabel } from "../lib/steps";
import { PlaybookPreview } from "./playbook-preview";
import { PlaybookStatusBadge } from "./playbook-status-badge";

export type LibraryAction = "rename" | "duplicate" | "delete";

export function PlaybookLibraryItem({ book, grid, busy, onAction }: {
  book: PlaybookSummary;
  grid: boolean;
  busy: boolean;
  onAction(action: LibraryAction): void;
}) {
  const navigate = useNavigate();
  const trigger = useRef<HTMLButtonElement>(null);
  const triggerId = useId();
  const [menu, setMenu] = useState<{ x: number; y: number; anchorTop?: number }>();
  const { latest, nextRunAt } = book;
  const attention = latest && (needsPlaybookReview(book) || latest.status === "failed");
  const active = !!latest && playbookInProgress(latest.status);
  const choose = (action: LibraryAction) => {
    setMenu(undefined);
    onAction(action);
  };
  const openMenu = (rect: DOMRect) => setMenu({ x: rect.right - 180, y: rect.bottom + 6, anchorTop: rect.top - 6 });

  return <li className={cn("group/row relative min-w-0", grid
    ? "glass-surface overflow-hidden rounded-xl"
    : "border-t border-primary-100 first:border-t-0 hover:border-transparent hover:[&+li]:border-transparent dark:border-primary/5")}
    onContextMenu={event => {
      event.preventDefault();
      if (!busy) setMenu({ x: event.clientX, y: event.clientY });
    }}>
    <Button className={cn("block w-full rounded-xl text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50",
      grid ? "hover:bg-primary-200/35 dark:hover:bg-primary/5" : "group-hover/row:bg-primary-100/70 dark:group-hover/row:bg-primary/5")}
      onClick={() => navigate(playbookHref(book.id, attention ? latest.id : undefined))}>
      {grid && <PlaybookPreview steps={book.preview} />}
      <span className={cn("flex items-center gap-3", grid ? "px-4 py-3" : "py-3 pl-2 pr-12")}>
        {!grid && <Playbooks aria-hidden className="size-4 shrink-0 text-primary-500" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-s font-medium" title={book.title}>{book.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-primary-500">
            <span>{book.stepCount} {book.stepCount === 1 ? "step" : "steps"}</span>
            {nextRunAt != null && <span className="inline-flex items-center gap-1">
              <Clock aria-hidden className="size-3" />Next {timeLabel(nextRunAt)}
            </span>}
          </span>
        </span>
        {latest ? <PlaybookStatusBadge status={latest.status} />
          : <span className="text-xs text-primary-500">{nextRunAt != null ? "Scheduled" : book.scheduledRevision != null ? "Webhook enabled" : "Draft"}</span>}
      </span>
    </Button>
    <Button ref={trigger} id={triggerId} variant="icon" aria-label={`Actions for ${book.title}`} aria-haspopup="menu"
      aria-expanded={!!menu} disabled={busy}
      className={cn("absolute right-2 rounded-full aria-expanded:bg-primary-200 dark:aria-expanded:bg-primary-800",
        "opacity-0 disabled:opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100",
        grid ? "top-2" : "top-1/2 -translate-y-1/2")}
      onClick={event => menu ? setMenu(undefined) : openMenu(event.currentTarget.getBoundingClientRect())}
      onKeyDown={event => {
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        openMenu(event.currentTarget.getBoundingClientRect());
      }}>
      <Ellipsis aria-hidden className="size-4" />
    </Button>
    {menu && <DropdownMenu isOpen position={menu} triggerRef={trigger} aria-labelledby={triggerId}
      minWidth={180} origin={menu.anchorTop == null ? "auto" : "right"} onClose={() => setMenu(undefined)}>
      <DropdownMenuItem onClick={() => choose("rename")}><Edit aria-hidden className="size-4" />Rename</DropdownMenuItem>
      <DropdownMenuItem onClick={() => choose("duplicate")}><Duplicate aria-hidden className="size-4" />Duplicate</DropdownMenuItem>
      <div role="separator" className="mx-2 my-1.5 border-t border-primary-200/70 dark:border-primary/10" />
      <DropdownMenuItem variant="danger" disabled={active} onClick={() => choose("delete")}>
        <Trash aria-hidden className="size-4" />Delete
      </DropdownMenuItem>
    </DropdownMenu>}
  </li>;
}
