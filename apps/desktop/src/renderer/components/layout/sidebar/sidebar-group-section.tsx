import { useEffect, useId, useState, type MouseEvent, type ReactNode } from "react";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setWorkspaceGroupExpanded } from "@/lib/redux/slices/appSettingsSlice";
import { Button, Text, type SortableHandle } from "@/components/ui";
import { ArrowUp, New } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

/** Shared by the header's own glyph and any a caller supplies in its place. */
export const SIDEBAR_ACTION_ICON =
  "size-3.5 text-primary-800 dark:text-primary-200 hover:text-primary-900 dark:hover:text-primary-100";

const SECTION_HIGHLIGHT =
  "group-hover/section:text-primary-950 group-focus-visible/section:text-primary-950 dark:group-hover/section:text-primary dark:group-focus-visible/section:text-primary";

/**
 * A collapsible sidebar section: header row (label, count, hover "+" action)
 * over an animated children well. Extracted from the workspace list so the
 * chat list's "Projects" tree can share it — it is agnostic about what the
 * children are. A `groupKey` persists expansion in appSettings.
 */
export function SidebarGroupSection({
  groupKey,
  revealKey,
  label,
  labelTint,
  labelWeight = "normal",
  icon,
  // count,
  action,
  secondaryAction,
  sortHandle,
  children,
}: {
  groupKey?: string;
  /** Opens this saved group when a new draft becomes current inside it. */
  revealKey?: string;
  label: string;
  /**
   * Optional text colour class for a quieter section heading.
   * Absent or empty keeps the neutral `contrast` tone, independent of its icon.
   */
  labelTint?: string;
  labelWeight?: "normal" | "medium";
  /** A function form gets the open state, so the glyph can track the accordion. */
  icon?: ReactNode | ((expanded: boolean) => ReactNode);
  count: number;
  /**
   * Hover-revealed action on the header. The glyph names what the click makes:
   * a plus for one more of what the section already lists (another worktree
   * under a project), the New mark for starting something fresh (a chat).
   * Defaults to New.
   */
  action?: {
    label: string;
    onClick: (event: MouseEvent<HTMLElement>) => void;
    icon?: ReactNode;
    menuOpen?: boolean;
  };
  /**
   * Optional sibling action rendered before the primary "+" action. Its click
   * carries the event so a caller can anchor a menu to the button it came from.
   */
  secondaryAction?: {
    label: string;
    onClick: (event: MouseEvent<HTMLElement>) => void;
    icon: ReactNode;
    menuOpen?: boolean;
    fadeOnHover?: boolean;
    current?: boolean;
  };
  /**
   * Makes the header the handle of a `SortableItem`: dragging it, or Alt+Arrow
   * while it has focus, moves the whole section.
   */
  sortHandle?: SortableHandle;
  children: ReactNode;
}) {
  const dispatch = useAppDispatch();
  const contentId = useId();
  const [localExpanded, setLocalExpanded] = useState(true);
  // Absent means expanded — a group the user has never touched starts open.
  const savedExpanded = useAppSelector(
    (state) => groupKey === undefined ? undefined : state.appSettings.workspaceGroupExpanded[groupKey],
  );
  const expanded = groupKey === undefined ? localExpanded : savedExpanded ?? true;
  useEffect(() => {
    if (groupKey && revealKey) dispatch(setWorkspaceGroupExpanded({ groupKey, expanded: true }));
  }, [dispatch, groupKey, revealKey]);
  const toggleExpanded = () => {
    if (groupKey === undefined) setLocalExpanded(current => !current);
    else dispatch(setWorkspaceGroupExpanded({ groupKey, expanded: !expanded }));
  };
  const isSortable = !!sortHandle?.listeners;

  return (
    <div className="">
      <div
        ref={sortHandle?.ref}
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={contentId}
        onPointerDown={(event) => {
          // A press on one of the header's own buttons is a click on that
          // button, never the start of a drag.
          if ((event.target as HTMLElement).closest("button")) return;
          sortHandle?.listeners?.onPointerDown?.(event);
        }}
        onClick={() => {
          if (sortHandle?.consumeDragClick()) return;
          toggleExpanded();
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          sortHandle?.onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleExpanded();
          }
        }}
        className={`group/section w-full flex items-center gap-1.5 px-2 py-1.5 mb-0.5 rounded-xl ${
          isSortable
            ? "cursor-grab active:cursor-grabbing"
            : "cursor-pointer"
        }`}
      >
        {icon && (
          <span className="grid size-3.5 shrink-0 place-items-center text-xs leading-none">
            {typeof icon === "function" ? icon(expanded) : icon}
          </span>
        )}
        <Text
          as="span"
          size="s"
          tone={labelTint ? "inherit" : "secondary"}
          className={cn("min-w-0 truncate transition-colors duration-200 motion-reduce:transition-none", labelTint, SECTION_HIGHLIGHT)}
          weight={labelWeight}
        >
          {label}
        </Text>
        {/* Rotation adds left padding to the visible stroke when the chevron points right. */}
        <ArrowUp
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 translate-y-px text-primary-600 transition-[color,rotate,translate] duration-200 dark:text-primary-400 motion-reduce:transition-none",
            SECTION_HIGHLIGHT,
            expanded ? "rotate-180" : "-translate-x-[1.5px] rotate-90",
          )}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {/* <Text
            as="span"
            size="xxs"
            tone="secondary"
            className="tabular-nums group-hover/section:hidden"
          >
            {count}
          </Text> */}
          {secondaryAction && (
            <Button
              tooltip={secondaryAction.label}
              onClick={(e) => {
                e.stopPropagation();
                secondaryAction.onClick(e);
              }}
              className={cn(
                "items-center rounded-md p-0.5 aria-current:bg-primary-950/8 dark:aria-current:bg-primary/10",
                secondaryAction.menuOpen ? "flex" : secondaryAction.fadeOnHover ? [
                  "pointer-events-none flex opacity-0 transition-opacity duration-200 motion-reduce:transition-none",
                  "group-hover/section:pointer-events-auto group-hover/section:opacity-100",
                  "group-focus-visible/section:pointer-events-auto group-focus-visible/section:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100",
                  "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
                ] : "hidden group-hover/section:flex group-focus-within/section:flex",
              )}
              aria-label={secondaryAction.label}
              aria-current={secondaryAction.current ? "page" : undefined}
              aria-haspopup={secondaryAction.menuOpen !== undefined ? "menu" : undefined}
              aria-expanded={secondaryAction.menuOpen}
            >
              {secondaryAction.icon}
            </Button>
          )}
          {action && (
            <Button
              tooltip={action.label}
              onClick={(e) => {
                e.stopPropagation();
                action.onClick(e);
              }}
              className={`${action.menuOpen ? "flex" : "hidden group-hover/section:flex group-focus-within/section:flex"} items-center p-0.5 cursor-pointer rounded-md`}
              aria-label={action.label}
              aria-haspopup={action.menuOpen !== undefined ? "menu" : undefined}
              aria-expanded={action.menuOpen}
            >
              {action.icon ?? <New className={SIDEBAR_ACTION_ICON} />}
            </Button>
          )}
        </div>
      </div>
      <div
        id={contentId}
        inert={!expanded}
        aria-hidden={!expanded}
        className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${
          expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
