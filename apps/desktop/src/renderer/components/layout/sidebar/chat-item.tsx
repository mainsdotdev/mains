import { useRef, useState, type MouseEvent } from "react";
import {
  AnimatedTitle,
  AsciiSpinner,
  type AsciiSpinnerVariant,
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSub,
  Input,
  Text,
  Tooltip,
} from "@/components/ui";
import {
  Archive,
  Close,
  Edit,
  List,
  OpenWith,
  Option,
  Page,
  Pin,
  PinFilled,
  Plus,
  Selected,
  Trash,
  Worktree,
} from "@/components/ui/icons";
import type { Collection, RecentRun } from "@/lib/redux/api";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { getModeConfig } from "@/lib/mode-config";
import { ProjectIcon } from "./project-icon";
import { SidebarItemHoverCard } from "./sidebar-item-hover-card";
import type { BridgeBackendInfo } from "@mains/contracts/bridge";
import type { ChatSection } from "@mains/contracts/chat-sections";
import { DeviceBadge } from "@/features/bridge/components/device-badge";
import { SIDEBAR_PROJECT_CHILD_ROW_CLASS } from "@/lib/sidebar-layout";

/** What the row prints — title, else the goal's first line. */
export function chatLabel(run: Pick<RecentRun, "title" | "goal">): string {
  const title = run.title?.trim();
  if (title) return title;
  const goalLine = run.goal
    ?.split("\n")
    .find((line) => line.trim())
    ?.trim();
  if (goalLine) return goalLine;
  return "Untitled chat";
}

interface ChatItemProps {
  inProject?: boolean;
  workspaceContext?: { branch: string | null; isWorktree: boolean };
  device?: BridgeBackendInfo;
  run: RecentRun;
  variant: AsciiSpinnerVariant;
  isActive: boolean;
  onSelect: () => void;
  /** Opens the linked Atlas Page with this chat selected. */
  onOpenPage?: () => void;
  onHandoff?: () => void;
  /** Reversible: the chat leaves the list but is restorable in Settings → Archive. */
  onArchive: () => void;
  /** Permanent: the run row and its turns go for good. Confirmed by the caller. */
  onDelete: () => void;
  onRename: (title: string) => void;
  collections: Collection[];
  onMove: (collectionId: string | null) => void;
  sectionActions?: {
    sections: readonly ChatSection[];
    onCreate: () => void;
    onMove: (sectionId: string | null) => void;
  };
  isPinned?: boolean;
  onTogglePin?: () => void;
}

export function ChatItem({
  run,
  device,
  variant,
  isActive,
  onSelect,
  onOpenPage,
  onHandoff,
  onArchive,
  onDelete,
  onRename,
  collections,
  onMove,
  sectionActions,
  isPinned = false,
  onTogglePin,
  workspaceContext,
  inProject = false,
}: ChatItemProps) {
  const isLive = (run.status === "running" || run.status === "queued") && (!run.isReplica || device?.online === true);
  const canPin = !!onTogglePin;
  const currentSection = sectionActions?.sections.find((section) => section.id === run.chatSectionId);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuPosition, setMenuPosition] = useState({
    x: 0,
    y: 0,
    anchorTop: 0,
  });
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  useSuppressBrowserView(isMenuOpen);
  const [draft, setDraft] = useState<string | null>(null);
  // Escape leaves without saving, but it also blurs the input — this tells the
  // blur handler the edit was already abandoned.
  const abandoned = useRef(false);

  const label = chatLabel(run);
  const isEditing = draft !== null;

  const startRename = () => {
    if (run.isReplica) return;
    setIsMenuOpen(false);
    abandoned.current = false;
    setDraft(label);
  };

  const commitRename = () => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (next && next !== label) onRename(next);
  };

  const openMenu = (event: MouseEvent) => {
    event.stopPropagation();
    if (run.isReplica) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuPosition({
        x: rect.right,
        y: rect.bottom,
        anchorTop: rect.top,
      });
    }
    setIsMenuOpen(true);
  };

  const move = (collectionId: string | null) => {
    setIsMenuOpen(false);
    onMove(collectionId);
  };

  return (
    <SidebarItemHoverCard
      title={label}
      updatedAt={run.updatedAt}
      description={
        workspaceContext ? workspaceContext.branch ?? undefined :
        collections.find((collection) => collection.id === run.collectionId)
          ?.name ?? getModeConfig(run.mode).label
      }
      disabled={isEditing || isMenuOpen}
      actions={run.isReplica ? [] : [
        ...(canPin ? [{
          label: isPinned ? "Unpin chat" : "Pin chat",
          icon: isPinned ? (
            <PinFilled className="size-4" />
          ) : (
            <Pin className="size-4" />
          ),
          pressed: isPinned,
          onSelect: () => onTogglePin?.(),
        }] : []),
        {
          label: "Rename chat",
          icon: <Edit className="size-4" />,
          onSelect: startRename,
        },
        {
          label: "Archive chat",
          icon: <Archive className="size-4" />,
          onSelect: onArchive,
        },
        {
          label: "Delete chat",
          icon: <Trash className="size-4" />,
          onSelect: onDelete,
          variant: "danger",
        },
      ]}
    >
      <div
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        aria-keyshortcuts="ArrowRight"
        onClick={isEditing ? undefined : onSelect}
        onKeyDown={(e) => {
          if (isEditing || e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        className={`group/chat relative w-full flex items-center gap-1.5 ${inProject ? SIDEBAR_PROJECT_CHILD_ROW_CLASS : "px-2.5 py-1.5"} rounded-[10px] cursor-pointer transition-colors ${
          isActive
            ? "bg-primary/50 glass-outline-soft glass-outline dark:bg-primary/5"
            : "hover:bg-primary/50 dark:hover:bg-primary/5"
        }`}
      >
        {isLive && (
          // Project rows place the spinner in the existing indent so titles
          // stay aligned. The spinner never contributes to the row's height.
          <span className={inProject ? "absolute bottom-0 left-2.5 top-0 w-3" : "relative shrink-0 w-3 self-stretch"}>
            <span className="absolute inset-0 flex items-center justify-center">
              <AsciiSpinner variant={variant} kind="circle" />
            </span>
          </span>
        )}
        <span className="relative flex min-w-0 flex-1 items-center gap-0.5">
          {onOpenPage && !isEditing && (
            <Button
              variant="icon"
              iconSize="xs"
              tooltip="Open linked Atlas page"
              tooltipPosition="right"
              aria-label="Open page"
              onClick={(event) => {
                event.stopPropagation();
                onOpenPage();
              }}
              // The icon button's own padding sits the glyph to the right of
              // a chat title that has no page. Pull it back so they share an edge.
              className="-ml-1"
            >
              <Page aria-hidden="true" />
            </Button>
          )}
          {isEditing ? (
            <Input
              variant="bare"
              value={draft}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraft(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onBlur={() => {
                if (abandoned.current) setDraft(null);
                else commitRename();
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") {
                  abandoned.current = true;
                  setDraft(null);
                }
              }}
              aria-label="Chat title"
              className="block w-full bg-transparent text-s text-primary-950 dark:text-primary"
            />
          ) : (
            // The title is written twice: the generated one lands seconds
            // after the run starts, and a rename replaces it. Both arrive as a
            // prop change, and the wipe is what tells them apart from a
            // re-render — the same treatment the run tab gives its title.
            // Tone stays on `Text`; the animated span only carries layout.
            <Text
              as="span"
              size="s"
              tone={isActive ? "contrast" : "default"}
              className="block min-w-0 flex-1"
            >
              <AnimatedTitle title={label} className="block truncate" />
            </Text>
          )}
        </span>
        {workspaceContext?.isWorktree && <Tooltip content={`Worktree${workspaceContext.branch ? ` · ${workspaceContext.branch}` : ""}`} position="right">
          <span role="img" aria-label={`Worktree${workspaceContext.branch ? `: ${workspaceContext.branch}` : ""}`} className="flex shrink-0 items-center text-purple-500 dark:text-purple-400">
            <Worktree className="size-3.5" aria-hidden="true" />
          </span>
        </Tooltip>}
        {run.isReplica && device && <DeviceBadge backend={device} compact />}
        {!run.isReplica && <div
          className={`ml-auto flex items-center gap-1 shrink-0 ${
            isEditing ? "hidden" : ""
          }`}
        >
          {canPin && <Button
            variant="icon" iconSize="xs"
            tooltip={isPinned ? "Unpin chat" : "Pin chat"}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin?.();
            }}
            className="hidden group-hover/chat:flex"
            aria-label={isPinned ? "Unpin chat" : "Pin chat"}
            aria-pressed={isPinned}
          >
            {/* Filled while pinned, outline while it is only an offer — the
                glyph carries the state, not just the colour. */}
            {isPinned ? (
              <PinFilled className="w-3.5 h-3.5" />
            ) : (
              <Pin className="w-3.5 h-3.5" />
            )}
          </Button>}
          <Button
            variant="icon" iconSize="xs"
            ref={triggerRef}
            tooltip="Chat options"
            onClick={openMenu}
            className="hidden group-hover/chat:flex group-focus-within/chat:flex [@media(hover:none)]:flex"
            aria-label="Chat options"
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
          >
            <Option className="w-3.5 h-3.5" />
          </Button>
        </div>}
      </div>
      <DropdownMenu
        isOpen={isMenuOpen && !run.isReplica}
        aria-label="Chat actions"
        position={menuPosition}
        onClose={() => setIsMenuOpen(false)}
      >
        <DropdownMenuItem onClick={startRename}>
          <Edit className="size-3.5" />
          <span>Rename</span>
        </DropdownMenuItem>
        {canPin && <DropdownMenuItem
          onClick={() => {
            setIsMenuOpen(false);
            onTogglePin?.();
          }}
        >
          <Pin className="size-3.5" />
          <span>{isPinned ? "Unpin" : "Pin"}</span>
        </DropdownMenuItem>}
        {onHandoff && <DropdownMenuItem disabled={isLive} onClick={() => {
          setIsMenuOpen(false);
          onHandoff();
        }}>
          <OpenWith className="size-3.5" />
          <span>Handoff</span>
        </DropdownMenuItem>}
        {sectionActions && <DropdownMenuSub label={<><List className="size-3.5" /><span>Section</span></>}>
          {sectionActions.sections.map((section) => {
            const isCurrent = section.id === run.chatSectionId;
            return <DropdownMenuItem key={section.id} selected={isCurrent} indicator="none" onClick={() => {
              setIsMenuOpen(false);
              if (!isCurrent) sectionActions.onMove(section.id);
            }}>
              <List className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="flex min-w-0 items-center gap-1.5">
                {isCurrent && <Selected className="size-3.5 shrink-0" aria-hidden="true" />}
                <span className="truncate">{section.name}</span>
              </span>
            </DropdownMenuItem>;
          })}
          {run.chatSectionId && <DropdownMenuItem onClick={() => { setIsMenuOpen(false); sectionActions.onMove(null); }}>
            <Close className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Remove from {currentSection?.name ?? "section"}</span>
          </DropdownMenuItem>}
          {(sectionActions.sections.length > 0 || run.chatSectionId) && (
            <div role="separator" aria-orientation="horizontal" className="mx-1.5 my-1 h-px bg-primary-200/70 dark:bg-primary-700/40" />
          )}
          <DropdownMenuItem onClick={() => { setIsMenuOpen(false); sectionActions.onCreate(); }}>
            <Plus className="size-3.5 shrink-0" aria-hidden="true" /><span>New section…</span>
          </DropdownMenuItem>
        </DropdownMenuSub>}
        {run.mode !== "developer" && <DropdownMenuSub
          label={
            <>
              <OpenWith className="size-3.5" />
              <span>Move</span>
            </>
          }
        >
          <DropdownMenuItem
            selected={run.collectionId === null}
            indicator="none"
            onClick={() => move(null)}
          >
            {/* Holds the icon column open so every label starts at the same
                place — "no project" has no icon to show. */}
            <span className="size-3.5 shrink-0" />
            <span>No project</span>
          </DropdownMenuItem>
          {collections.map((collection) => (
            <DropdownMenuItem
              key={collection.id}
              selected={run.collectionId === collection.id}
              indicator="none"
              onClick={() => move(collection.id)}
            >
              <ProjectIcon
                icon={collection.icon}
                projectName={collection.name}
              />
              <span className="truncate">{collection.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSub>}
        <DropdownMenuItem
          onClick={() => {
            setIsMenuOpen(false);
            onArchive();
          }}
        >
          <Archive className="size-3.5" />
          <span>Archive</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="danger"
          onClick={() => {
            setIsMenuOpen(false);
            onDelete();
          }}
        >
          <Trash className="size-3.5" />
          <span>Delete</span>
        </DropdownMenuItem>
      </DropdownMenu>
    </SidebarItemHoverCard>
  );
}
