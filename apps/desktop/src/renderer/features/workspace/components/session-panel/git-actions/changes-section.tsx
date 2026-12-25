import { useCallback, useState } from "react";
import NumberFlow from "@number-flow/react";
import { Diff, FileIconComponent, Review, Undo } from "@/components/ui/icons";
import { Alert, Button, Text, toast } from "@/components/ui";
import { useAppDispatch } from "@/lib/redux/hooks";
import { setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import { preloadWorkspaceReview } from "../../lazy-workspace-review";
import {
  useResyncWorkspaceDiffMutation,
  useDiscardWorkspacePathsMutation,
  useLazyGetLatestWorkspaceDiffQuery,
  type ChangedFile,
} from "@/lib/redux/api";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { DIFF_ADDED_TEXT, DIFF_REMOVED_TEXT } from "@/features/workspace/lib/severity";
import { useOpenFileInEditor } from "@/features/workspace/hooks/use-open-file-in-editor";
import { useOpenWorkspaceReview } from "@/features/workspace/hooks/use-open-workspace-review";
import { useOpenDiffInEditor } from "@/features/workspace/hooks/use-open-diff-in-editor";
import {
  parseFileDiffSegment,
  type FileChangeStatus,
} from "@/features/workspace/lib/parse-diff";
import { FileStatusLetter } from "@/features/workspace/components/file-status-letter";
import { describeDiscard } from "@/features/workspace/lib/describe-discard";
import { PanelItem, PanelCollapse } from "../panel-item";
import type { GitActionsPanel } from "./use-git-actions-panel";

/** An Undo waiting on confirmation. `key` is the row it came from. */
interface DiscardRequest {
  key: string;
  files: ChangedFile[];
}

/**
 * The working tree: its totals on the row, its files inside, and Undo on both.
 */
export function ChangesSection({ panel }: { panel: GitActionsPanel }) {
  const dispatch = useAppDispatch();
  const {
    workspaceId,
    begin,
    capture,
    busy,
    additions,
    deletions,
    changedFilePaths,
    hasChanges,
    refreshStatus,
    isSectionOpen,
    toggleSection,
  } = panel;

  const openReview = useOpenWorkspaceReview(workspaceId);
  const openFileInEditor = useOpenFileInEditor();
  const openDiffInEditor = useOpenDiffInEditor();

  const [isManualRefresh, setIsManualRefresh] = useState(false);
  /** Path being discarded, or "*" while the whole tree is. */
  const [discarding, setDiscarding] = useState<string | null>(null);
  /** The pending Undo, held until confirmed — discarding can't be undone. */
  const [confirmDiscard, setConfirmDiscard] = useState<DiscardRequest | null>(null);
  /** Path whose diff is being fetched, so its row can spin while it loads. */
  const [openingDiff, setOpeningDiff] = useState<string | null>(null);

  const [discardWorkspacePaths] = useDiscardWorkspacePathsMutation();
  // On demand only: the diff text is fetched when a file row is clicked, not
  // alongside the status this panel polls throughout a run.
  const [fetchLatestDiff] = useLazyGetLatestWorkspaceDiffQuery();
  // Recomputes + persists the canonical workspace diff and invalidates the
  // WorkspaceDiffs cache, so the sidebar workspace item (which reads that
  // stored diff) reflects the same numbers the panel shows live.
  const [resyncWorkspaceDiff] = useResyncWorkspaceDiffMutation();

  // Manual refresh: re-read the live panel status AND re-persist the workspace
  // diff (which refreshes the sidebar via cache invalidation). Tracked
  // separately from `isFetching` so only a click spins the icon — the live
  // refetches would otherwise flicker it for the whole run.
  const handleRefresh = useCallback(async () => {
    if (isManualRefresh) return;
    setIsManualRefresh(true);
    resyncWorkspaceDiff(workspaceId);
    try {
      await refreshStatus();
    } finally {
      setIsManualRefresh(false);
    }
  }, [workspaceId, isManualRefresh, refreshStatus, resyncWorkspaceDiff]);

  /**
   * Open a changed file as a diff. The row belongs to a list of *changes*, so a
   * click should show what changed rather than the whole current file — the
   * same thing the sidebar's Changes tab opens.
   *
   * The status payload carries paths and counts only, so the diff text is
   * pulled from the stored workspace diff and sliced down to this one file. A
   * snapshot that predates the change (or was never captured) yields no
   * segment; that's what the resync retry is for. If even that comes up empty —
   * a binary file, or one git no longer reports — the file itself opens, so a
   * click is never a no-op.
   */
  const handleOpenFileDiff = useCallback(
    async (filePath: string) => {
      if (openingDiff) return;
      const current = capture();
      setOpeningDiff(filePath);
      try {
        const cached = await fetchLatestDiff(workspaceId, true).unwrap();
        if (!current()) return;
        const segment = cached?.diffText
          ? parseFileDiffSegment(filePath, cached.diffText)
          : "";
        if (segment) {
          openDiffInEditor(filePath, segment);
          return;
        }

        await resyncWorkspaceDiff(workspaceId).unwrap();
        if (!current()) return;
        const fresh = await fetchLatestDiff(workspaceId, false).unwrap();
        if (!current()) return;
        const freshSegment = fresh?.diffText
          ? parseFileDiffSegment(filePath, fresh.diffText)
          : "";
        if (freshSegment) {
          openDiffInEditor(filePath, freshSegment);
          return;
        }
      } catch {
        // Fall through — the file view is always available.
      } finally {
        setOpeningDiff(null);
      }
      if (current()) openFileInEditor(filePath);
    },
    [
      workspaceId,
      openingDiff,
      capture,
      fetchLatestDiff,
      resyncWorkspaceDiff,
      openDiffInEditor,
      openFileInEditor,
    ],
  );

  /**
   * Run a confirmed Undo: restore those files to their HEAD state. One file
   * from a file row, every listed file from the summary row — the panel undoes
   * exactly what it is showing.
   */
  const handleDiscard = useCallback(
    async ({ key, files }: DiscardRequest) => {
      if (busy || discarding || files.length === 0) return;
      const paths = files.map((f) => f.path);
      const lease = begin("discard", JSON.stringify(paths));
      if (!lease) return;
      let accepted = false;
      setDiscarding(key);
      try {
        await discardWorkspacePaths({ workspaceId, paths }).unwrap();
        accepted = true;
        if (!lease.current()) return;
        toast.success(
          paths.length === 1
            ? `Reverted ${paths[0].split("/").pop()}`
            : `Reverted ${paths.length} files`,
        );
        refreshStatus();
      } catch (err) {
        if (!lease.current()) return;
        toast.error(extractErrorMessage(err, "Failed to revert changes."));
      } finally {
        if (lease.current()) { setDiscarding(null); setConfirmDiscard(null); }
        lease.finish(accepted);
      }
    },
    [workspaceId, busy, discarding, begin, discardWorkspacePaths, refreshStatus],
  );

  return (
    <>
      <PanelItem
        icon={<Diff className="size-4" />}
        label="Changes"
        expandable
        expanded={isSectionOpen("changes")}
        onClick={() => toggleSection("changes")}
        disabled={!hasChanges}
        // Refresh moved onto the icon so the row itself is free to expand.
        onIconClick={handleRefresh}
        iconTitle="Refresh git state"
        loading={isManualRefresh}
        hoverAction={
          hasChanges
            ? {
                icon: <Undo className="size-3.5" />,
                title: "Revert every change in the working tree",
                onClick: () =>
                  setConfirmDiscard({ key: "*", files: changedFilePaths }),
                pending: discarding === "*",
              }
            : undefined
        }
        trailing={
          // Animated digits so a count ticking up mid-run reads as movement
          // rather than a silent swap — same treatment as the diff summary bar.
          <Text
            as="span"
            size="xxs"
            tone="inherit"
            weight="medium"
            className="flex items-center gap-1"
          >
            <NumberFlow value={additions} prefix="+" className={DIFF_ADDED_TEXT} />
            <NumberFlow value={deletions} prefix="-" className={DIFF_REMOVED_TEXT} />
          </Text>
        }
      />
      <PanelCollapse isOpen={isSectionOpen("changes")}>
        {hasChanges && (
          <div className="p-1.5 pb-1">
            <Button
              onPointerEnter={preloadWorkspaceReview}
              onFocus={preloadWorkspaceReview}
              onClick={() => {
                openReview();
                dispatch(setSessionPanelOpen(false));
              }}
              className="button-neutral border-0 flex w-full items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-medium text-primary-900 dark:text-primary-100"
            >
              <Review className="size-3.5" />
              Open Review mode
            </Button>
          </div>
        )}
        {/* Capped like the subagent list — a big changeset shouldn't push the
            actions below it off the screen. */}
        <div className="max-h-56 overflow-y-auto noscrollbar">
          {changedFilePaths.map((file) => (
            <ChangedFileRow
              key={file.path}
              file={file}
              onOpen={handleOpenFileDiff}
              opening={openingDiff === file.path}
              onDiscard={() =>
                setConfirmDiscard({ key: file.path, files: [file] })
              }
              discarding={discarding === file.path}
            />
          ))}
        </div>
      </PanelCollapse>

      {/* Portals to the body, so it isn't clipped by the panel's scroll box. */}
      <Alert
        isOpen={!!confirmDiscard}
        title={confirmDiscard ? describeDiscard(confirmDiscard.files).title : ""}
        description={
          confirmDiscard ? describeDiscard(confirmDiscard.files).description : ""
        }
        primaryButtonText="Revert"
        secondaryButtonText="Cancel"
        primaryButtonVariant="danger"
        onPrimary={() => confirmDiscard && handleDiscard(confirmDiscard)}
        onSecondary={() => setConfirmDiscard(null)}
        isPrimaryLoading={discarding !== null}
      />
    </>
  );
}

function fileChangeStatus(status: string | undefined): FileChangeStatus {
  switch (status) {
    case "added":
    case "untracked":
    case "deleted":
    case "renamed":
    case "modified":
      return status;
    default:
      return "modified";
  }
}

/**
 * One changed file: name, its own +/-, and the same status letter the Changes
 * tab uses. A deleted file is struck through with a D — line counts alone
 * can't tell that apart from a file that only lost lines.
 */
function ChangedFileRow({
  file,
  onOpen,
  opening,
  onDiscard,
  discarding,
}: {
  file: ChangedFile;
  onOpen: (filePath: string) => void;
  /** Its diff is being fetched — the icon spins until the tab opens. */
  opening: boolean;
  onDiscard: () => void;
  discarding: boolean;
}) {
  const name = file.path.split("/").pop() || file.path;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : undefined;
  const status = fileChangeStatus(file.status);
  const isDeleted = status === "deleted";

  return (
    <PanelItem
      icon={
        <FileIconComponent
          fileName={name}
          extension={extension}
          className={`size-4${isDeleted ? " opacity-50" : ""}`}
        />
      }
      label={
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={`truncate${
              isDeleted
                ? " text-primary-600 line-through decoration-primary-800/50 dark:text-primary-400 dark:decoration-primary/50"
                : ""
            }`}
          >
            {name}
          </span>
        </span>
      }
      trailing={
        <Text
          as="span"
          size="xxs"
          tone="inherit"
          weight="medium"
          className="flex items-center gap-1.5"
        >
          {file.additions > 0 && (
            <span className={DIFF_ADDED_TEXT}>+{file.additions}</span>
          )}
          {file.deletions > 0 && (
            <span className={DIFF_REMOVED_TEXT}>-{file.deletions}</span>
          )}
          <FileStatusLetter
            status={status}
            title={
              status === "renamed" && file.oldPath
                ? `Renamed from ${file.oldPath}`
                : undefined
            }
          />
        </Text>
      }
      hoverAction={{
        icon: <Undo className="size-3.5" />,
        title: file.isNew
          ? `Delete ${file.path}`
          : `Revert ${file.path} to its committed state`,
        onClick: onDiscard,
        pending: discarding,
      }}
      loading={opening}
      title={`Open the diff for ${file.path}`}
      onClick={() => onOpen(file.path)}
    />
  );
}
