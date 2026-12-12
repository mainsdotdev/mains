import { useId, useRef, useState, type MouseEvent } from "react";
import {
  Alert,
  Body,
  Button,
  DropdownMenu,
  DropdownMenuItem,
  Input,
  Modal,
} from "@/components/ui";
import {
  Archive,
  Clipboard,
  Edit,
  Fork,
  Option,
  Pin,
  Trash,
} from "@/components/ui/icons";
import { useAppSelector } from "@/lib/redux/hooks";
import { useGetRunByIdQuery } from "@/lib/redux/api";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { isRunTab } from "../lib/repo-utils";
import { useChatActions } from "../hooks/use-chat-actions";
import { getProviderVariantById } from "@/lib/provider-variants";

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

function MenuSeparator() {
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      className="mx-1.5 my-1 h-px bg-primary-200/70 dark:bg-primary-700/40"
    />
  );
}

/**
 * Everything the open chat can have done to it, from the window's top bar —
 * the sidebar row's menu reachable without hunting for the row. Work and Chat
 * place the trigger inside their single conversation tab.
 *
 * Renders nothing in Code: that mode's runs belong to a workspace, whose own
 * menus already own these verbs.
 */
export function ChatActionsMenu({ aboveBrowser = false }: { aboveBrowser?: boolean }) {
  const { mode } = useModeConfig();
  const titleId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });
  const [menuOrigin, setMenuOrigin] = useState<"top-left" | "top-right">("top-left");
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  useSuppressBrowserView(aboveBrowser && isMenuOpen);

  // The open tab, with none of the session panel's fallback to the run a file
  // was opened from: this menu acts on the chat in front of the user, and an
  // empty composer is not one — "new-run" and "editor" both mean no chat yet.
  const sessionRunId = useAppSelector((state) =>
    isRunTab(state.workspace.activeTab) ? state.workspace.activeTab : null,
  );
  // `currentData`, never `data`: RTK Query's `data` keeps the last successful
  // result once the hook skips or its arg changes, so closing a chat for the
  // new-chat screen would leave this menu on screen — still pointing at the
  // chat that was left. `currentData` empties with the tab.
  const { currentData: run } = useGetRunByIdQuery(sessionRunId ?? "", {
    skip: !sessionRunId,
  });
  const {
    renameChat,
    toggleChatPin,
    forkChat,
    copyLastMessage,
    archiveChat,
    deleteChat,
  } = useChatActions();

  if (mode === "developer" || !run || run.isReplica) return null;

  const label = chatTitle(run);
  const isPinned = run.pinnedAt !== null;

  const openMenu = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const opensLeft = rect.right + MENU_WIDTH > window.innerWidth - 8;
    setMenuOrigin(opensLeft ? "top-right" : "top-left");
    setMenuPosition({
      x: opensLeft ? rect.right - MENU_WIDTH : rect.left,
      y: rect.bottom + 4,
    });
    setIsMenuOpen(true);
  };

  /** Every item closes the menu first — none of them leaves it standing. */
  const act = (action: () => void) => () => {
    setIsMenuOpen(false);
    action();
  };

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
        ref={triggerRef}
        tooltip="Chat options"
        tooltipPosition="bottom"
        onClick={openMenu}
        aria-label="Chat options"
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        className="relative z-(--z-panel-toggle)"
      >
        <Option className="size-3.75" />
      </Button>
      <DropdownMenu
        isOpen={isMenuOpen}
        aria-label="Chat actions"
        position={menuPosition}
        minWidth={MENU_WIDTH}
        origin={menuOrigin}
        className={aboveBrowser ? "z-10000" : undefined}
        onClose={() => setIsMenuOpen(false)}
      >
        <DropdownMenuItem onClick={act(() => setRenameDraft(label))}>
          <Edit className="size-3.5" />
          <span>Rename</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={act(() => void toggleChatPin(run))}>
          <Pin className="size-3.5" />
          <span>{isPinned ? "Unpin" : "Pin"}</span>
        </DropdownMenuItem>
        <MenuSeparator />
        {getProviderVariantById(run.providerId)?.enableForkRun && !run.isArchived &&
          run.status !== "running" && run.status !== "queued" && <DropdownMenuItem onClick={act(() => void forkChat(run))}>
          <Fork className="size-3.5 rotate-90" />
          <span>Fork</span>
        </DropdownMenuItem>}
        <DropdownMenuItem onClick={act(() => void copyLastMessage(run))}>
          <Clipboard className="size-3.5" />
          <span>Copy recent message</span>
        </DropdownMenuItem>
        <MenuSeparator />
        <DropdownMenuItem onClick={act(() => void archiveChat(run))}>
          <Archive className="size-3.5" />
          <span>Archive</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="danger"
          onClick={act(() => setIsConfirmingDelete(true))}
        >
          <Trash className="size-3.5" />
          <span>Delete</span>
        </DropdownMenuItem>
      </DropdownMenu>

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
        description="This chat and its messages are permanently deleted. Archive instead to keep it recoverable from Settings → Archive."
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
