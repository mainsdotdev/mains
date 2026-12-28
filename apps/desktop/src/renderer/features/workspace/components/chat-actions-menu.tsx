import { useContext, useId, useRef, useState, type MouseEvent } from "react";
import {
  Alert,
  Body,
  Button,
  ActionDropdown,
  type DropdownAction,
  Input,
  Modal,
  toast,
} from "@/components/ui";
import {
  ArrowUp,
  Chat,
  Clipboard,
  Fork,
  Link,
  Option,
} from "@/components/ui/icons";
import { OpenSplitContext } from "@/components/layout/split/context";
import { useAppSelector } from "@/lib/redux/hooks";
import { useCreateChatSectionMutation, useGetRunByIdQuery, useListChatSectionsQuery, useSetChatSectionMutation, type Run } from "@/lib/redux/api";
import { useModeConfig } from "@/hooks/use-mode-config";
import { isRunTab } from "../lib/repo-utils";
import { useSideChats } from "../hooks/use-side-chats";
import { useChatActions } from "../hooks/use-chat-actions";
import { getProviderVariantById } from "@/lib/provider-variants";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { ChatSectionNameDialog } from "./chat-section-name-dialog";
import { ConversationShareDialog } from "./conversation-share-dialog";
import { chatMenuItems, type ChatSectionActions } from "./chat-menu-items";

/** Same rule the sidebar row prints by: title, else the goal's first line. */
function chatTitle(run: { title: string | null; goal: string | null }): string {
  const title = run.title?.trim();
  if (title) return title;
  const goalLine = run.goal?.split("\n").find((line) => line.trim())?.trim();
  return goalLine || "Untitled chat";
}

/**
 * Fixed so the menu's placement can be chosen before its width is measured.
 * Comfortably wider than the longest row ("Copy recent message"), so the
 * measured width matches and the alignment does not drift.
 */
const MENU_WIDTH = 240;

export function ChatActionsMenu({ aboveBrowser = false, compact, projectRunId, onArchive }: {
  aboveBrowser?: boolean;
  compact?: boolean;
  /** Project headings remain visible while an editor or review owns the active tab. */
  projectRunId?: string;
  onArchive?: () => void;
}) {
  const { mode } = useModeConfig();
  const sessionRunId = useAppSelector((state) => isRunTab(state.workspace.activeTab) ? state.workspace.activeTab : null);
  const runId = mode === "developer" ? projectRunId : sessionRunId;
  const { currentData: run } = useGetRunByIdQuery(runId ?? "", { skip: !runId });

  if (!run || run.isReplica) return null;
  if (mode === "developer") {
    return run.mode === "developer" && <ProjectChatActions key={run.id} run={run} aboveBrowser={aboveBrowser} onArchive={onArchive} />;
  }
  return <ChatActions key={run.id} run={run} aboveBrowser={aboveBrowser} compact={compact} />;
}

function ProjectChatActions({ run, aboveBrowser, onArchive }: { run: Run; aboveBrowser: boolean; onArchive?: () => void }) {
  const { currentData: sections } = useListChatSectionsQuery(run.accountId, { skip: !run.workspaceId });
  const open = useContext(OpenSplitContext);
  const children = useSideChats(run, !!open);
  const sideChats: DropdownAction[] = !open ? [] : children.flatMap(child => {
    const { workspaceId, spaceId, sideChatParentId } = child;
    if (!workspaceId || !spaceId) return [];
    const title = chatTitle(child);
    return [{ label: title, symbol: "bubble.left", icon: <Chat className="size-3.5" />,
      onSelect: () => open({ kind: "chat", id: child.id, runId: child.id, title, workspaceId, spaceId, sideChatParentId }) }];
  });
  const [createSection] = useCreateChatSectionMutation();
  const [setSection] = useSetChatSectionMutation();
  const [creatingSection, setCreatingSection] = useState(false);
  const target = { accountId: run.accountId, runId: run.id };

  return <>
    <ChatActions run={run} aboveBrowser={aboveBrowser} project onArchive={onArchive} sideChats={sideChats} sectionActions={sections && {
      sections,
      onCreate: () => setCreatingSection(true),
      onMove: (sectionId) => {
        void setSection({ ...target, sectionId }).unwrap().catch((error) => {
          toast.error(extractErrorMessage(error, "Could not update chat section"));
        });
      },
    }} />
    {creatingSection && <ChatSectionNameDialog onClose={() => setCreatingSection(false)}
      onSave={(name) => createSection({ ...target, name }).unwrap()} />}
  </>;
}

function ChatActions({ run, aboveBrowser, project, compact = project, onArchive, sectionActions, sideChats }: {
  run: Run;
  aboveBrowser: boolean;
  project?: boolean;
  compact?: boolean;
  onArchive?: () => void;
  sectionActions?: ChatSectionActions;
  sideChats?: DropdownAction[];
}) {
  const titleId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });
  const [menuOrigin, setMenuOrigin] = useState<"top-left" | "top-right">("top-left");
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const {
    renameChat,
    toggleChatPin,
    forkChat,
    copyLastMessage,
    archiveChat,
    deleteChat,
  } = useChatActions();

  const label = chatTitle(run);
  const isPinned = run.pinnedAt != null;
  const menuWidth = project ? 144 : MENU_WIDTH;

  const openMenu = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const opensLeft = rect.left + menuWidth > window.innerWidth - 8;
    setMenuOrigin(opensLeft ? "top-right" : "top-left");
    setMenuPosition({
      x: opensLeft ? rect.right - menuWidth : rect.left,
      y: rect.bottom + 4,
    });
    setIsMenuOpen((open) => !open);
  };

  const extra: DropdownAction[] = [];
  if (sideChats?.length && isMenuOpen) {
    extra.push({ label: `Side chats (${sideChats.length})`, icon: <Chat className="size-3.5" />,
      symbol: "bubble.left.and.bubble.right", submenu: sideChats });
  }
  if (isMenuOpen) {
    extra.push({ label: "Share chat", symbol: "square.and.arrow.up", icon: <Link className="size-3.5" />,
      onSelect: () => setSharing(true) });
  }
  if (!project && isMenuOpen) {
    if (getProviderVariantById(run.providerId)?.enableForkRun && !run.isArchived &&
        run.status !== "running" && run.status !== "queued") {
      extra.push({ label: "Fork", symbol: "arrow.triangle.branch", icon: <Fork className="size-3.5 rotate-90" />,
        onSelect: () => void forkChat(run) });
    }
    extra.push({ label: "Copy recent message", symbol: "doc.on.doc", icon: <Clipboard className="size-3.5" />,
      onSelect: () => void copyLastMessage(run) });
  }

  const commitRename = () => {
    if (renameDraft === null) return;
    const next = renameDraft.trim();
    setRenameDraft(null);
    if (next && next !== label) void renameChat(run, next);
  };

  const confirmDelete = async () => {
    setIsDeleting(true);
    try {
      await deleteChat(run);
      setIsConfirmingDelete(false);
    } catch {
      // The hook already reported it; keep the dialog open to retry.
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <Button
        variant="icon"
        iconSize={compact ? "sm" : undefined}
        ref={triggerRef}
        tooltip="Chat options"
        tooltipPosition="bottom"
        onClick={openMenu}
        aria-label="Chat options"
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        className="relative z-(--z-panel-toggle)"
      >
        {compact ? <ArrowUp aria-hidden="true" className="size-3.5 rotate-180" /> : <Option className="size-3.75" />}
      </Button>
      {isMenuOpen && <ActionDropdown
        label="Chat actions"
        position={menuPosition}
        triggerRef={triggerRef}
        minWidth={menuWidth}
        origin={menuOrigin}
        aboveBrowser={aboveBrowser}
        className={aboveBrowser ? "z-10000" : undefined}
        onClose={() => setIsMenuOpen(false)}
        items={chatMenuItems({
          isPinned, sectionActions, sectionId: run.chatSectionId, extra,
          onRename: () => setRenameDraft(label),
          onTogglePin: () => void toggleChatPin(run),
          onArchive: onArchive ?? (() => void archiveChat(run)),
          onDelete: () => setIsConfirmingDelete(true),
        })}
      />}

      {sharing && <ConversationShareDialog runId={run.id} onClose={() => setSharing(false)} returnFocusRef={triggerRef} />}

      <Modal
        isOpen={renameDraft !== null}
        onClose={() => setRenameDraft(null)}
        aria-labelledby={titleId}
        initialFocusRef={renameInputRef}
        className="max-w-md w-full rounded-4xl px-6 pt-5 pb-6"
      >
        <Body as="h2" id={titleId} weight="medium" className="mb-4">
          Rename chat
        </Body>
        <Input
          ref={renameInputRef}
          value={renameDraft ?? ""}
          onChange={(event) => setRenameDraft(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          aria-label="Chat title"
          onKeyDown={(event) => {
            if (event.key === "Enter") commitRename();
          }}
        />
        <div className="mt-5 flex gap-3">
          <Button
            className="flex-1"
            variant="secondary"
            onClick={() => setRenameDraft(null)}
          >
            Cancel
          </Button>
          <Button
            className="flex-1"
            variant="primary"
            onClick={commitRename}
            disabled={!renameDraft?.trim()}
          >
            Save
          </Button>
        </div>
      </Modal>

      <Alert
        isOpen={isConfirmingDelete}
        title={`Delete ${label}?`}
        // Names the reversible neighbour, so the choice between the two menu
        // entries is clear at the moment it matters.
        description={sideChats?.length ? "This chat and its side chats will be permanently deleted."
          : "This chat and its messages are permanently deleted. Archive instead to keep it recoverable from Settings → Archive."}
        primaryButtonText="Delete"
        secondaryButtonText="Cancel"
        primaryButtonVariant="danger"
        isPrimaryLoading={isDeleting}
        onPrimary={() => void confirmDelete()}
        onSecondary={() => setIsConfirmingDelete(false)}
      />
    </>
  );
}
