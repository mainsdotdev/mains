import { useCallback, useEffect, useState } from "react";
import type { ReviewSource } from "@mains/contracts/review-diff";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { reconcileReviewFileStates, setReviewFileCollapsed, setReviewFileReviewed, type ReviewFileState } from "@/lib/redux/slices/workspaceSlice";
import { workspaceReviewKey } from "../../../../shared/ui-state-keys";
import type { ReviewFile } from "../lib/review-diff";

type FileStates = Readonly<Record<string, ReviewFileState>>;
const EMPTY: FileStates = Object.freeze({});

/**
 * Reviewed marks and open/closed files for the diff on screen. Uncommitted and
 * Branch marks are saved per workspace. A commit's marks stay in this pane: its
 * diff never changes, and saved marks would pile up for every commit opened.
 */
export function useReviewFileStates({ workspaceId, source, commitSha, files, isSettled }: {
  workspaceId: string;
  source: ReviewSource;
  commitSha: string | undefined;
  files: readonly ReviewFile[];
  /** The files are the current diff, not a loading or outgoing one. */
  isSettled: boolean;
}) {
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const stored = source === "commit" ? undefined : source;
  const saved = useAppSelector((state) => stored && state.workspace.reviewFileStatesByWorkspace[workspaceReviewKey(backendId, workspaceId, stored)]);
  const [byCommit, setByCommit] = useState<Readonly<Record<string, FileStates>>>({});
  const fileStates = (stored ? saved : commitSha && byCommit[commitSha]) || EMPTY;

  useEffect(() => {
    if (isSettled && stored) dispatch(reconcileReviewFileStates({ backendId, workspaceId, source: stored, files }));
  }, [dispatch, backendId, workspaceId, stored, isSettled, files]);

  const setCommitFile = useCallback((path: string, next: (previous?: ReviewFileState) => ReviewFileState) => {
    if (!commitSha) return;
    setByCommit((all) => ({ ...all, [commitSha]: { ...all[commitSha], [path]: next(all[commitSha]?.[path]) } }));
  }, [commitSha]);
  const onReviewedChange = useCallback(({ path, patchId }: ReviewFile, reviewed: boolean) => {
    if (stored) dispatch(setReviewFileReviewed({ backendId, workspaceId, source: stored, path, patchId, reviewed }));
    else setCommitFile(path, () => ({ patchId, reviewed, collapsed: reviewed }));
  }, [dispatch, backendId, workspaceId, stored, setCommitFile]);
  const onCollapsedChange = useCallback(({ path, patchId }: ReviewFile, collapsed: boolean) => {
    if (stored) dispatch(setReviewFileCollapsed({ backendId, workspaceId, source: stored, path, patchId, collapsed }));
    else setCommitFile(path, (previous) => ({ patchId, collapsed, reviewed: !!previous?.reviewed }));
  }, [dispatch, backendId, workspaceId, stored, setCommitFile]);
  return { fileStates, onReviewedChange, onCollapsedChange };
}
