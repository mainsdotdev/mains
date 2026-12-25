import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { LazyMotion, domAnimation, m } from "motion/react";
import { FileDiff, Virtualizer, useVirtualizer, type DiffLineAnnotation } from "@pierre/diffs/react";
import { DEFAULT_VIRTUAL_FILE_METRICS, type SelectedLineRange } from "@pierre/diffs";
import type { ReviewComment } from "@mains/contracts/review-comments";
import type { ReviewSource } from "@mains/contracts/review-diff";
import { Button, Checkbox, DiffFileHeader, Text, Tooltip, toast } from "@/components/ui";
import { Refresh, Review } from "@/components/ui/icons";
import { PreviewPanelControls } from "@/components/layout/preview-panel-controls";
import { useGetBranchDiffQuery, useGetLatestWorkspaceDiffQuery, useResyncWorkspaceDiffMutation } from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { reconcileReviewFileStates, setReviewFileReviewed, setReviewFileCollapsed, type ReviewFileState } from "@/lib/redux/slices/workspaceSlice";
import { workspaceReviewKey } from "../../../../shared/ui-state-keys";
import { useIsDarkMode } from "@/hooks/use-is-dark-mode";
import { DIFF_TYPOGRAPHY_STYLE, patchDiffOptions } from "@/lib/diff-style";
import { DIFF_ADDED_TEXT, DIFF_REMOVED_TEXT } from "../lib/severity";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { cn } from "@/lib/cn";
import { useComposerContextActions, useComposerReviewComments } from "../hooks/use-composer-context";
import { useReviewPanelTransition } from "../hooks/use-review-panel-transition";
import { reviewFiles, reviewLineRangeText, reviewCommentMatches, type ReviewDiffStyle, type ReviewFile } from "../lib/review-diff";
import { useReviewFileNavigation, type ReviewFileNavigation, type ReviewFileTarget } from "../hooks/use-review-file-navigation";
import { ReviewCommentCard, ReviewCommentEditor } from "./review-comment-card";
import { ReviewDiffProvider } from "./review-diff-provider";
import { ReviewSourceSelect } from "./review-source-select";
import { ReviewToolbar } from "./review-toolbar";

interface DraftLine { side: ReviewComment["side"]; lineNumber: number; endLineNumber?: number; lineText: string }
interface Annotation { comments: ReviewComment[]; draft?: DraftLine }
const EMPTY_REVIEW_FILE_STATES: Readonly<Record<string, ReviewFileState>> = Object.freeze({});

const ReviewGutterTooltip = forwardRef<{ attach: (button: HTMLButtonElement) => void }>(function ReviewGutterTooltip(_props, ref) {
  const [target, setTarget] = useState<HTMLButtonElement | null>(null);
  useImperativeHandle(ref, () => ({ attach: setTarget }), []);
  return target && <Tooltip target={target} position="right" autoHideAfter={4000} hideOnClick
    className="max-w-72 whitespace-normal"
    content="To comment on multiple lines, drag + from the first line to the last, or click the first line number, Shift-click the last, then click +." />;
});

const ReviewFileDiff = memo(function ReviewFileDiff({ file, workspaceId, rootPath, baseBranch, onCommentAdded, diffStyle, registerFile, reviewed, onReviewedChange, collapsed, onCollapsedChange }: {
  file: ReviewFile;
  workspaceId: string;
  rootPath: string;
  /** Set in the Branch view, so a comment says which diff its line numbers belong to. */
  baseBranch?: string;
  onCommentAdded?: () => void;
  diffStyle: ReviewDiffStyle;
  registerFile: (path: string, target: ReviewFileTarget) => () => void;
  reviewed: boolean;
  onReviewedChange: (file: ReviewFile, reviewed: boolean) => void;
  collapsed: boolean;
  onCollapsedChange: (file: ReviewFile, collapsed: boolean) => void;
}) {
  const section = useRef<HTMLElement>(null);
  const header = useRef<HTMLButtonElement>(null);
  const gutterTooltip = useRef<{ attach: (button: HTMLButtonElement) => void }>(null);
  const [draft, setDraft] = useState<DraftLine | null>(null);
  const [selectedLines, setSelectedLines] = useState<SelectedLineRange | null>(null);
  const reviewComments = useComposerReviewComments(workspaceId, file.path);
  const { add, update, remove } = useComposerContextActions();
  const isDark = useIsDarkMode();
  const codeFontSize = useAppSelector((state) => state.appSettings.codeFontSize);
  const metrics = useMemo(() => ({ ...DEFAULT_VIRTUAL_FILE_METRICS, lineHeight: codeFontSize * 5 / 3 }), [codeFontSize]);
  const diffOptions = patchDiffOptions(isDark);
  const comments = useMemo(() => reviewComments.filter((comment) => reviewCommentMatches(comment, workspaceId, file)), [reviewComments, workspaceId, file]);
  useLayoutEffect(() => {
    if (!section.current) return;
    return registerFile(file.path, { element: section.current, expand: () => onCollapsedChange(file, false), focus: () => header.current?.focus({ preventScroll: true }) });
  }, [file, registerFile, onCollapsedChange]);
  const annotations = useMemo(() => {
    const grouped = new Map<string, DiffLineAnnotation<Annotation>>();
    for (const comment of comments) {
      const lineNumber = comment.endLineNumber ?? comment.lineNumber;
      const key = `${comment.side}:${lineNumber}`;
      const annotation = grouped.get(key) ?? { side: comment.side, lineNumber, metadata: { comments: [] } };
      annotation.metadata.comments.push(comment);
      grouped.set(key, annotation);
    }
    if (draft) {
      const lineNumber = draft.endLineNumber ?? draft.lineNumber;
      const key = `${draft.side}:${lineNumber}`;
      const annotation = grouped.get(key) ?? { side: draft.side, lineNumber, metadata: { comments: [] } };
      annotation.metadata.draft = draft;
      grouped.set(key, annotation);
    }
    return [...grouped.values()];
  }, [comments, draft]);
  const additions = file.diff?.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0) ?? 0;
  const deletions = file.diff?.hunks.reduce((sum, hunk) => sum + hunk.deletionLines, 0) ?? 0;
  const status = file.diff?.type === "new" ? "A" : file.diff?.type === "deleted" ? "D" : file.diff?.prevName ? "R" : "M";
  const openComment = ({ start, end, side = "additions", endSide = side }: SelectedLineRange) => {
    if (!file.diff) return;
    if (side !== endSide) { setSelectedLines(null); return; }
    const lineNumber = Math.min(start, end);
    const endLineNumber = Math.max(start, end);
    const lineText = reviewLineRangeText(file.diff, side, lineNumber, endLineNumber);
    if (lineText === undefined) { setSelectedLines(null); return; }
    setSelectedLines({ start: lineNumber, end: endLineNumber, side });
    setDraft({ side, lineNumber, ...(endLineNumber !== lineNumber ? { endLineNumber } : {}), lineText });
  };
  return <section ref={section} className="border-b border-primary-200/60 dark:border-primary-800/60" aria-label={`Changes in ${file.path}`}>
    <div className="sticky top-0 z-10 flex items-center diff-file-surface">
      <DiffFileHeader ref={header} path={file.path} previousPath={file.diff?.prevName} status={status}
        additions={additions} deletions={deletions} expanded={!collapsed} onToggle={() => onCollapsedChange(file, !collapsed)}
        commentCount={comments.length} muted={reviewed} />
      <label className={`flex shrink-0 items-center gap-1.5 pr-4 text-xs text-primary-500 ${file.reviewUnavailable ? "cursor-not-allowed" : "cursor-pointer"}`}
        title={file.reviewUnavailable ? "The file's changes cannot be verified. Refresh changes to try again." : undefined}>
        <Checkbox checked={reviewed} disabled={file.reviewUnavailable}
          aria-label={file.reviewUnavailable ? `Review unavailable for ${file.path}` : `Reviewed ${file.path}`}
          onChange={(checked) => onReviewedChange(file, checked)} />
        <span>{file.reviewUnavailable ? "Review unavailable" : "Reviewed"}</span>
      </label>
    </div>
    {!collapsed && <ReviewGutterTooltip ref={gutterTooltip} />}
    {!collapsed && (file.diff?.hunks.length ? <FileDiff fileDiff={file.diff}
      style={DIFF_TYPOGRAPHY_STYLE} metrics={metrics} lineAnnotations={annotations} selectedLines={selectedLines}
      options={{ ...diffOptions, diffStyle, enableGutterUtility: true,
        unsafeCSS: `${diffOptions.unsafeCSS ?? ""}
          [data-utility-button] {
            background: var(--color-${isDark ? "primary" : "primary-950"}) !important;
            color: var(--color-${isDark ? "primary-950" : "primary"}) !important;
            border-radius: 12px !important;
          }`,
        enableLineSelection: true,
        onLineSelectionStart: setSelectedLines,
        onLineSelectionChange: setSelectedLines,
        onLineSelected: (range) => {
          if (!range || !file.diff || range.side !== (range.endSide ?? range.side) ||
            reviewLineRangeText(file.diff, range.side ?? "additions", Math.min(range.start, range.end), Math.max(range.start, range.end)) === undefined) {
            setSelectedLines(null);
          } else setSelectedLines(range);
        },
        onGutterUtilityClick: openComment,
        onLineEnter: ({ numberElement, annotationSide, lineNumber }) => {
          const button = numberElement.querySelector<HTMLButtonElement>("[data-utility-button]");
          if (!button) return;
          gutterTooltip.current?.attach(button);
          button.setAttribute("aria-label", `Add comment on ${annotationSide === "deletions" ? "L" : "R"}${lineNumber} in ${file.path}`);
          // The library handles pointer selection; keyboard and accessibility clicks need a click handler.
          button.onclick = (event) => { if (event.detail === 0) openComment({ start: lineNumber, end: lineNumber, side: annotationSide }); };
          button.onkeydown = (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            openComment({ start: lineNumber, end: lineNumber, side: annotationSide });
          };
        } }}
      renderAnnotation={({ metadata }) => <div className="space-y-2 px-3 py-3" style={{ fontFamily: "var(--font-sans)" }}>
        {metadata.comments.map((comment) => <ReviewCommentCard key={comment.id} comment={comment}
          onUpdate={(text) => update({ kind: "review", ...comment, comment: text })}
          onRemove={() => remove({ kind: "review", ...comment })} />)}
        {metadata.draft && <div className="glass-card max-w-2xl rounded-xl p-3">
          <Text as="div" size="xs" tone="subtle" className="mb-2">Comment on {metadata.draft.side === "deletions" ? "L" : "R"}{metadata.draft.lineNumber}{metadata.draft.endLineNumber ? `-${metadata.draft.endLineNumber}` : ""}</Text>
          <ReviewCommentEditor key={`${file.patchId}:${metadata.draft.side}:${metadata.draft.lineNumber}:${metadata.draft.endLineNumber ?? metadata.draft.lineNumber}`}
            onCancel={() => { setDraft(null); setSelectedLines(null); }} onSave={(comment) => {
              const line = metadata.draft!;
              add({ kind: "review", id: crypto.randomUUID(), workspaceId, filePath: file.path,
                absolutePath: `${rootPath.replace(/\/$/, "")}/${line.side === "deletions" ? file.diff?.prevName ?? file.path : file.path}`,
                patchId: file.patchId, ...line, comment, ...(baseBranch ? { baseBranch } : {}) });
              setDraft(null);
              setSelectedLines(null);
              onCommentAdded?.();
            }} />
        </div>}
      </div>} />
      : <p className="px-4 py-6 text-xs text-primary-500">{file.error ?? (file.diff?.prevName ? "File renamed without text changes." : "No text changes to display.")}</p>)}
  </section>;
});

const ReviewFileList = memo(function ReviewFileList({ files, workspaceId, rootPath, baseBranch, onCommentAdded, diffStyle, navigationRef, fileStates, onReviewedChange, onCollapsedChange }: {
  files: readonly ReviewFile[];
  workspaceId: string;
  rootPath: string;
  baseBranch?: string;
  onCommentAdded?: () => void;
  diffStyle: ReviewDiffStyle;
  navigationRef: Ref<ReviewFileNavigation>;
  fileStates: Readonly<Record<string, ReviewFileState>>;
  onReviewedChange: (file: ReviewFile, reviewed: boolean) => void;
  onCollapsedChange: (file: ReviewFile, collapsed: boolean) => void;
}) {
  const registerFile = useReviewFileNavigation(useVirtualizer(), navigationRef);
  return files.map((file) => {
    const saved = fileStates[file.path];
    const current = saved?.patchId === file.patchId ? saved : undefined;
    return <ReviewFileDiff key={`${workspaceId}:${file.path}:${file.patchId}`}
      file={file} workspaceId={workspaceId} rootPath={rootPath} baseBranch={baseBranch} onCommentAdded={onCommentAdded}
      diffStyle={diffStyle} registerFile={registerFile}
      reviewed={!file.reviewUnavailable && !!current?.reviewed} onReviewedChange={onReviewedChange}
      collapsed={!!current?.collapsed} onCollapsedChange={onCollapsedChange} />;
  });
});

export function WorkspaceReview({ workspaceId, rootPath, embedded = false, isExpanded = false, onToggleExpanded, chatVisible = false, setChatHost, onCommentAdded }: {
  workspaceId: string;
  rootPath: string;
  embedded?: boolean;
  isExpanded?: boolean;
  onToggleExpanded?: () => void;
  chatVisible?: boolean;
  onToggleChat?: () => void;
  setChatHost?: (node: HTMLDivElement | null) => void;
  onCommentAdded?: () => void;
}) {
  const header = useRef<HTMLElement>(null);
  const navigation = useRef<ReviewFileNavigation>(null);
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const [source, setSource] = useState<ReviewSource>("uncommitted");
  const reviewKey = workspaceReviewKey(backendId, workspaceId, source);
  const fileStates = useAppSelector((state) => state.workspace.reviewFileStatesByWorkspace[reviewKey] ?? EMPTY_REVIEW_FILE_STATES);
  const [diffStyle, setDiffStyle] = useState<ReviewDiffStyle>("unified");
  const showsBranch = source === "branch";
  const uncommitted = useGetLatestWorkspaceDiffQuery(workspaceId, { skip: showsBranch });
  const branch = useGetBranchDiffQuery(workspaceId, { skip: !showsBranch, refetchOnMountOrArgChange: true });
  const branchDiff = showsBranch ? branch.currentData : undefined;
  const branchError = showsBranch && branch.isError && !branch.isFetching
    ? extractErrorMessage(branch.error, "Failed to load the branch changes.") : null;
  const snapshot = showsBranch ? branchDiff : uncommitted.currentData;
  const isFetching = showsBranch ? branch.isFetching : uncommitted.isFetching;
  const sidebarCollapsed = useAppSelector((state) => state.appSettings.sidebarCollapsed);
  const { anchorRef, expandedBoundsRef, panelStyle, headerStyle, bodyStyle } = useReviewPanelTransition(isExpanded);
  const [resync, { isLoading: refreshing }] = useResyncWorkspaceDiffMutation();
  useEffect(() => {
    // Recompute the stored Git snapshot on open, just like the session panel.
    // The Branch view reads git itself and leaves that snapshot alone.
    if (!showsBranch) void resync(workspaceId);
  }, [resync, workspaceId, showsBranch]);
  const files = useMemo(() => reviewFiles(snapshot?.diffText ?? "", snapshot?.files ?? []), [snapshot]);
  const reviewedCount = files.filter((file) => !file.reviewUnavailable && fileStates[file.path]?.patchId === file.patchId && fileStates[file.path].reviewed).length;
  useEffect(() => {
    // Undefined is still loading; null is an authoritative empty snapshot.
    if (snapshot === undefined || isFetching) return;
    dispatch(reconcileReviewFileStates({ backendId, workspaceId, source, files }));
  }, [dispatch, backendId, workspaceId, source, snapshot, isFetching, files]);
  const onReviewedChange = useCallback((file: ReviewFile, reviewed: boolean) => {
    dispatch(setReviewFileReviewed({ backendId, workspaceId, source, path: file.path, patchId: file.patchId, reviewed }));
  }, [dispatch, backendId, workspaceId, source]);
  const onCollapsedChange = useCallback((file: ReviewFile, collapsed: boolean) => {
    dispatch(setReviewFileCollapsed({ backendId, workspaceId, source, path: file.path, patchId: file.patchId, collapsed }));
  }, [dispatch, backendId, workspaceId, source]);
  const reviewComments = useComposerReviewComments(workspaceId);
  const filesByPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  // A comment made in the other view is not outdated, just out of sight here.
  const stale = useMemo(() => snapshot === undefined ? [] : reviewComments.filter((comment) => {
    if (!!comment.baseBranch !== showsBranch) return false;
    const file = filesByPath.get(comment.filePath);
    return !file || !reviewCommentMatches(comment, workspaceId, file);
  }), [snapshot, showsBranch, reviewComments, filesByPath, workspaceId]);
  const refresh = async () => {
    try { await resync(workspaceId).unwrap(); }
    catch (error) { toast.error(extractErrorMessage(error, "Failed to refresh changes.")); }
  };
  return <div ref={anchorRef} className="relative h-full min-h-0">
    {!embedded && <div ref={expandedBoundsRef} aria-hidden="true" className="pointer-events-none invisible fixed inset-y-0 right-0 p-1.25"
      style={{
        width: "calc(100% - var(--content-left) + 0.3rem)",
        scrollMarginLeft: "var(--shell-header-inset-left, 0px)",
        minHeight: "var(--shell-header-height)",
      }} />}
    <LazyMotion features={domAnimation}>
      <m.div data-workspace-review="" className={embedded ? "h-full" : "pointer-events-none fixed"} style={embedded ? undefined : panelStyle}>
        <div className="flex h-full min-h-0 flex-col">
          <m.header ref={header} className={cn("pointer-events-auto relative flex shrink-0 items-center gap-1 border-b border-primary-200/60 bg-primary px-4 dark:border-primary-800/60 dark:bg-primary-950",
            embedded ? "min-h-10" : "rounded-t-2xl")}
            style={embedded ? undefined : headerStyle}>
            {!embedded && <>
              <span aria-hidden="true" className={cn("absolute -left-3 bottom-0 size-3 transition-opacity duration-150 ease-out",
                "[--review-corner-color:var(--color-primary)] dark:[--review-corner-color:var(--color-primary-950)]",
                isExpanded && sidebarCollapsed ? "opacity-100" : "opacity-0")}
                style={{ background: "radial-gradient(circle at top left, transparent 12px, var(--review-corner-color) 12px)" }} />
              <Review className="size-4 text-primary-500" /><span className="text-sm font-medium text-primary-500">Review</span>
            </>}
            <ReviewSourceSelect source={source} onChange={setSource} />
            <span className="min-w-0 flex-1 truncate text-s ml-1 text-primary-500">{branchDiff ? `vs ${branchDiff.baseBranch} · ` : ""}{files.length} file{files.length === 1 ? "" : "s"} · {reviewedCount} reviewed</span>
            {branchDiff && <Text as="span" size="xxs" weight="medium" className="flex shrink-0 gap-1 font-mono tabular-nums">
              <span className={DIFF_ADDED_TEXT}>+{branchDiff.additions.toLocaleString("en-US")}</span>
              <span className={DIFF_REMOVED_TEXT}>-{branchDiff.deletions.toLocaleString("en-US")}</span>
            </Text>}
            <ReviewToolbar files={files} anchorRef={header} onJump={(path) => navigation.current?.jumpToFile(path)}
              diffStyle={diffStyle} onStyleChange={setDiffStyle} />
            <Button variant="icon" type="button" aria-label="Refresh review changes" disabled={refreshing || isFetching} onClick={() => void refresh()}>
              <Refresh className={refreshing ? "animate-spin" : undefined} />
            </Button>
            {onToggleExpanded && <PreviewPanelControls label="Review" isExpanded={isExpanded} onToggleExpanded={onToggleExpanded}
              chatVisible={chatVisible} />}
          </m.header>
          <m.div className="pointer-events-auto relative isolate min-h-0 flex-1 overflow-hidden rounded-b-2xl bg-primary dark:bg-primary-950"
            style={embedded ? undefined : bodyStyle}>
            <ReviewDiffProvider>
              <Virtualizer key={source} className="h-full overflow-y-auto" contentClassName={embedded ? "pb-4" : "pb-56"}>
                {!!stale.length && <p className="border-b border-primary-200/60 px-4 py-3 text-xs text-primary-500 dark:border-primary-800/60">
                  {stale.length} comment{stale.length === 1 ? " refers" : "s refer"} to an earlier diff. Their original code is kept in the chat attachment.
                </p>}
                {branchError && <p role="alert" className="border-b border-primary-200/60 px-4 py-3 text-xs text-primary-500 dark:border-primary-800/60">{branchError}</p>}
                {!!branchDiff?.omittedFiles && <p className="border-b border-primary-200/60 px-4 py-3 text-xs text-primary-500 dark:border-primary-800/60">
                  This branch has a very large diff. The {branchDiff.omittedFiles === 1 ? "largest file is" : `${branchDiff.omittedFiles} largest files are`} listed without changes.
                </p>}
                <ReviewFileList files={files} workspaceId={workspaceId} rootPath={rootPath} baseBranch={branchDiff?.baseBranch} onCommentAdded={onCommentAdded}
                  diffStyle={diffStyle} navigationRef={navigation} fileStates={fileStates}
                  onReviewedChange={onReviewedChange} onCollapsedChange={onCollapsedChange} />
                {!files.length && !branchError && <div className="flex h-60 flex-col items-center justify-center gap-2 text-primary-500">
                  <Review className="size-5" /><p className="text-xs">{isFetching ? "Loading changes…" : "No changes detected."}</p>
                </div>}
              </Virtualizer>
            </ReviewDiffProvider>
            {setChatHost && <div ref={setChatHost} className="pointer-events-none absolute inset-0 z-20" />}
          </m.div>
        </div>
      </m.div>
    </LazyMotion>
  </div>;
}
