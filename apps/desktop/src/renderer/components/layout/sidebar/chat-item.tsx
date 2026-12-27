import { useRef, useState, type MouseEvent } from "react";
import {
  AnimatedTitle,
  AsciiSpinner,
  type AsciiSpinnerVariant,
  Button,
  ActionDropdown,
  Input,
  Text,
  Tooltip,
} from "@/components/ui";
import {
  Archive,
  Edit,
  New,
  OpenWith,
  Option,
  Page,
  Pin,
  PinFilled,
  Trash,
  Worktree,
} from "@/components/ui/icons";
import type { Collection, RecentRun } from "@/lib/redux/api";
import { getProviderVariantById } from "@/lib/provider-variants";
import { getModeConfig } from "@/lib/mode-config";
import { RunProviderIcons } from "@/features/workspace/components/run-provider-icons";
import { chatMenuItems, type ChatSectionActions } from "@/features/workspace/components/chat-menu-items";
import { ProjectIcon } from "./project-icon";
import { SidebarItemHoverCard } from "./sidebar-item-hover-card";
import type { WorkspaceOpenWith } from "./use-workspace-open-with";
import type { BridgeBackendInfo } from "@mains/contracts/bridge";
import { DeviceBadge } from "@/features/bridge/components/device-badge";
import { SIDEBAR_PROJECT_CHILD_ROW_CLASS } from "@/lib/sidebar-layout";

export const DRAFT_CHAT_TITLE = "New chat";

function chatRowClass(inProject: boolean, isActive: boolean) {
  return `group/chat relative w-full flex items-center gap-1.5 ${inProject ? SIDEBAR_PROJECT_CHILD_ROW_CLASS : "px-2.5 py-1.5"} rounded-[10px] cursor-pointer transition-colors ${
    isActive ? "bg-shell-selection glass-outline-soft glass-outline" : "hover:bg-primary/50 dark:hover:bg-primary/5"
  }`;
}

export function DraftChatItem({ providerId, inProject = false, onSelect }: {
  providerId?: string;
  inProject?: boolean;
  onSelect(): void;
}) {
  const provider = providerId ? getProviderVariantById(providerId) : undefined;
  return <Button variant="bare" aria-label={`${DRAFT_CHAT_TITLE} draft`} aria-current="page" onClick={onSelect} className={chatRowClass(inProject, true)}>
    {provider ? <RunProviderIcons small provider={provider} /> : <New aria-hidden className="size-3.5 shrink-0" />}
    <Text as="span" size="s" tone="contrast" className="truncate">{DRAFT_CHAT_TITLE}</Text>
  </Button>;
}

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
  workspaceContext?: { branch: string | null; isWorktree: boolean; openWith?: WorkspaceOpenWith };
  device?: BridgeBackendInfo;
  run: RecentRun;
  variant: AsciiSpinnerVariant;
  isActive: boolean;
  onSelect: () => void;
  /** Opens the linked Atlas Page with this chat selected. */
  onOpenPage?: () => void;
  /** Reversible: the chat leaves the list but is restorable in Settings → Archive. */
  onArchive: () => void;
  /** Permanent: the run row and its turns go for good. Confirmed by the caller. */
  onDelete: () => void;
  onRename: (title: string) => void;
  collections: Collection[];
  onMove: (collectionId: string | null) => void;
  sectionActions?: ChatSectionActions;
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
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuPosition, setMenuPosition] = useState({
    x: 0,
    y: 0,
    anchorTop: 0,
  });
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  // Escape leaves without saving, but it also blurs the input — this tells the
  // blur handler the edit was already abandoned.
  const abandoned = useRef(false);

  const label = chatLabel(run);
  const isEditing = draft !== null;
  const openWith = workspaceContext?.openWith;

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
    if (isMenuOpen) { setIsMenuOpen(false); return; }
    openWith?.preload();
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

  return (
    <SidebarItemHoverCard
      title={label}
      onHover={openWith?.preload}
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
        className={chatRowClass(inProject, isActive)}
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
        <RunProviderIcons small provider={getProviderVariantById(run.providerId)} previousProviderIds={run.previousProviderIds} />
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
      {isMenuOpen && !run.isReplica && <ActionDropdown
        key={run.id}
        label="Chat actions"
        loading={openWith?.loading}
        position={menuPosition}
        triggerRef={triggerRef}
        aboveBrowser
        onClose={() => setIsMenuOpen(false)}
        items={chatMenuItems({
          isPinned, onTogglePin, onRename: startRename, onArchive, onDelete,
          sectionActions, sectionId: run.chatSectionId,
          extra: run.mode === "developer" ? openWith?.items() : [{
            label: "Move", symbol: "folder", icon: <OpenWith className="size-3.5" />,
            submenu: [
              { label: "No project", selected: run.collectionId === null,
                icon: <span className="size-3.5 shrink-0" />, onSelect: () => onMove(null) },
              ...collections.map(collection => ({
                label: collection.name,
                selected: run.collectionId === collection.id,
                icon: <ProjectIcon icon={collection.icon} projectName={collection.name} />,
                onSelect: () => onMove(collection.id),
              })),
            ],
          }],
        })}
      />}
    </SidebarItemHoverCard>
  );
}
