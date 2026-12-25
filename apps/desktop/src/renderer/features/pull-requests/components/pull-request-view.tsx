import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  useGetPrDetailQuery, useGetPrAvailabilityQuery, useGetPrWatchQuery, useSetPrWatchMutation,
  pullRequestsApi, pullRequestDetailTag,
  type PrMergeMethod, type PrRefInput, type PullRequestSummary,
} from "@/lib/redux/api/pullRequestsApi";
import {
  ActionDropdown, Body, Button, getSegmentedTabId, Heading3,
  SegmentedTabs, SendButton, Text, Textarea, toast,
} from "@/components/ui";
import { Bell, Branch, ArrowUp, Check, External, Link, PullRequest, Refresh } from "@/components/ui/icons";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { formatDate } from "@/lib/format-date";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { warmDiffHighlighter } from "@/lib/diff-highlighter";
import { useAppDispatch } from "@/lib/redux/hooks";
import { getTransport, onTransportChange } from "@/lib/transport";
import { canonicalPrRef, githubPullRequestUrl, pullRequestKey } from "../lib/pull-request-link";
import { PrDiffView } from "./pr-diff-view";
import { PullRequestMateAction, PullRequestMateReviews } from "./pr-mate-review";
import { Avatar, Markdown } from "./pr-content";
import { PrActivitySection } from "./pr-activity";
import { PrChecksCard } from "./pr-checks-card";
import { PrReviewAction } from "./pr-review-action";
import { PullRequestActionsContext, usePrDraft, usePullRequestActions } from "../hooks/use-pull-request-actions";

const SHOW_MATE_REVIEW_ACTION = false;

const MERGE_METHODS: { value: PrMergeMethod; label: string }[] = [
  { value: "merge", label: "Merge" },
  { value: "squash", label: "Squash and merge" },
  { value: "rebase", label: "Rebase and merge" },
];

/** Heading over the review threads and activity sections. */
function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <Body size="sm" weight="medium" className="mb-3">
      {children}
    </Body>
  );
}

export interface PullRequestViewProps {
  prRef: PrRefInput;
  initialPr?: PullRequestSummary;
  url?: string;
  /** Inactive preview tabs retain their drafts without polling or mounting diffs. */
  active?: boolean;
  watchRunId?: string | null;
}

export function PullRequestView(props: PullRequestViewProps) {
  const [backendGeneration, setBackendGeneration] = useState(0);
  useLayoutEffect(() => onTransportChange(() => setBackendGeneration((generation) => generation + 1)), []);
  return <PullRequestContent key={JSON.stringify([pullRequestKey(props.prRef), backendGeneration])} {...props} />;
}

function PullRequestContent({ prRef, initialPr, url: suppliedUrl, active = true, watchRunId }: PullRequestViewProps) {
  const ref = canonicalPrRef(prRef);
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const id = useId();
  const tabsId = id + "-tabs";
  const panelId = id + "-panel";
  const {
    currentData: detail, isFetching, isError,
  } = useGetPrDetailQuery(ref, {
    skip: !active,
    refetchOnMountOrArgChange: true,
    pollingInterval: active ? 30_000 : 0,
    skipPollingIfUnfocused: true,
  });
  const { currentData: availability } = useGetPrAvailabilityQuery(ref.provider, {
    skip: !active || !isError,
  });
  const { currentData: watch } = useGetPrWatchQuery(ref, { skip: !active, refetchOnMountOrArgChange: true });
  const [setWatch, { isLoading: isChangingWatch }] = useSetPrWatchMutation();
  const canStartWatching = !!watchRunId && detail?.state === "open" && !isError;
  const current = detail ?? initialPr;
  const url = detail?.url ?? suppliedUrl ?? initialPr?.url ?? githubPullRequestUrl(ref);
  const needsConnection = availability?.connected === false;
  const [tab, setTab] = useState<"summary" | "changes">("summary");
  const [selectedReview, setSelectedReview] = useState<{ id: string; version: number }>();
  const [mergeMethod, setMergeMethod] = useState<PrMergeMethod>("merge");
  const [mergeMenu, setMergeMenu] = useState<{ x: number; y: number; anchorTop: number; alignRight: true }>();
  const mergeTrigger = useRef<HTMLButtonElement>(null);
  const comment = usePrDraft();
  const commentText = comment.text;
  const { copy, isCopied } = useCopyToClipboard({
    onError: () => toast.error("Unable to copy the pull request link"),
  });
  useEffect(() => { if (active) void warmDiffHighlighter(); }, [active]);

  const actions = usePullRequestActions({ prRef: ref, detail, active, isError, isFetching });
  const isMerging = actions.pending?.kind === "merge";
  const isMarkingReady = actions.pending?.kind === "ready";
  const isCommenting = actions.pending?.kind === "comment";

  const refresh = () => {
    dispatch(pullRequestsApi.util.invalidateTags([pullRequestDetailTag(ref)]));
  };

  const toggleWatch = async () => {
    const change = watch ? { ...ref, watching: false as const }
      : canStartWatching && watchRunId ? { ...ref, watching: true as const, runId: watchRunId } : null;
    if (!change) return;
    const transport = getTransport();
    try {
      await setWatch(change).unwrap();
    } catch (error) {
      if (getTransport() !== transport) return;
      toast.error(extractErrorMessage(error, "Unable to update pull request watch"));
    }
  };

  const handleMerge = () => actions.run({ kind: "merge", method: mergeMethod });
  const handleMarkReady = () => actions.run({ kind: "ready" });
  const handleComment = () => {
    const sent = comment.capture();
    return actions.run({ kind: "comment", body: sent.body }, () => { sent.acknowledge(); });
  };
  const handleResolveThread = (threadId: string, resolved: boolean) => actions.run({ kind: "resolve", threadId, resolved });

  const isDraft = current?.isDraft && current.state === "open";
  const stateLabel = isDraft ? "Draft" : current?.state;
  const stateTone = isDraft ? "text-primary-500" : current?.state === "open" ? "text-success"
    : current?.state === "closed" ? "text-danger" : "text-accent";
  const hasConflicts = detail?.mergeable === "CONFLICTING";
  const canMerge = actions.can({ kind: "merge", method: mergeMethod });
  if (mergeMenu && !canMerge) setMergeMenu(undefined);

  return (
    <PullRequestActionsContext.Provider value={actions}>
    <div className="flex h-full min-h-0 flex-col text-primary-900 dark:text-primary-100 @container">
      <header className="shrink-0 border-b border-primary-200/60 dark:border-primary-800/60 px-5 @min-[560px]:px-8 pt-5 pb-3">
        <div className="flex items-center gap-2 text-xs">
          <Text as="span" size="xs" tone="subtle" className="truncate">{ref.owner}/{ref.repo}</Text>
          <Text as="span" size="xs" tone="subtle">#{ref.number}</Text>
          {stateLabel && <span className={"ml-auto flex shrink-0 items-center gap-1.5 capitalize " + stateTone}>
            <PullRequest className="size-3.5" />{stateLabel}
          </span>}
        </div>
        <Heading3 size="base" weight="medium" className="mt-2 wrap-break-word">
          {current?.title ?? "Pull request #" + ref.number}
        </Heading3>
        {current && <div className="mt-3 flex items-center gap-2 text-xs text-primary-500 dark:text-primary-400">
          <Avatar author={current.author} />
          <Text as="span" size="xs" weight="medium">{current.author?.login ?? "Unknown author"}</Text>
          <time dateTime={current.createdAt} title={new Date(current.createdAt).toLocaleString()}>{formatDate(current.createdAt)}</time>
        </div>}
        {current && <div className="mt-2 flex items-center gap-1.5 text-xs text-primary-500 dark:text-primary-400">
          <Branch className="size-3.5 shrink-0" />
          <span className="truncate" title={current.headRefName}>{current.headRefName}</span>
          <span aria-hidden>→</span>
          <span className="truncate" title={current.baseRefName}>{current.baseRefName}</span>
        </div>}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <SegmentedTabs id={tabsId} value={tab} onChange={setTab}
            options={[
              { value: "summary", label: "Summary" },
              { value: "changes", label: <span className="inline-flex items-center gap-2">Changes
                {current && <span className="tabular-nums text-xxs">
                  <span className="text-success">+{current.additions.toLocaleString()}</span>{" "}
                  <span className="text-danger">−{current.deletions.toLocaleString()}</span>
                </span>}
              </span> },
            ]} panelId={panelId} aria-label="Pull request view" className="w-fit" />
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-0.5 gap-y-2">
            {active && (watch || (watch === null && canStartWatching)) && (
              <Button variant={watch ? "bare" : "secondary"} onClick={() => void toggleWatch()} isLoading={isChangingWatch}
                className={watch
                  ? "status-badge inline-flex min-h-8 items-center justify-center gap-1.5 rounded-full px-3 py-1 text-s font-medium enabled:hover:opacity-85"
                  : "gap-1.5"}
                data-status-tone={watch ? "success" : undefined}
                disabled={isChangingWatch} aria-pressed={!!watch}
                tooltip={watch ? "Stop watching this pull request" : "Get notified about CI failures and new reviews"}>
                <Bell aria-hidden="true" className="size-3.5 shrink-0" />
                {watch ? "Watching" : "Watch PR"}
              </Button>
            )}
            <Button variant="icon" onClick={refresh} disabled={isFetching || !active}
              tooltip="Refresh pull request" aria-label="Refresh pull request">
              <Refresh className={"size-3.5" + (isFetching ? " animate-spin" : "")} />
            </Button>
            <Button variant="icon" onClick={() => { void copy(url); }} tooltip={isCopied ? "Copied" : "Copy link"} aria-label="Copy pull request link">
              {isCopied ? <Check className="size-3.5" /> : <Link className="size-3.5" />}
            </Button>
            <Button variant="icon" onClick={() => { void window.api.shell.openExternal(url); }} tooltip="Open on GitHub" aria-label="Open on GitHub">
              <External className="size-3.5" />
            </Button>
            {SHOW_MATE_REVIEW_ACTION && active && detail?.state === "open" && detail.revision && (
              <PullRequestMateAction pr={ref} revision={detail.revision} disabled={isError || isFetching}
                onReviewed={id => { setSelectedReview(previous => ({ id, version: (previous?.version ?? 0) + 1 })); setTab("summary"); }} />
            )}
            {detail && <PrReviewAction detail={detail} active={active} disabled={isError || !active} />}
            {current?.state === "open" && (isDraft ? (
              <Button variant="secondary" disabled={!actions.can({ kind: "ready" })} isLoading={isMarkingReady}
                onClick={handleMarkReady} className="ml-2">
                Ready for review
              </Button>
            ) : (
              <div className="relative ml-2">
                <div className="inline-flex overflow-hidden rounded-full bg-action text-white">
                  <Button disabled={!canMerge} isLoading={isMerging} onClick={handleMerge}
                    aria-label={isMerging ? "Merging…" : undefined}
                    className="px-3 py-1.5 text-xs font-medium enabled:hover:bg-white/12 enabled:active:bg-white/20 focus-visible:ring-white/85">
                    {MERGE_METHODS.find((method) => method.value === mergeMethod)?.label}
                  </Button>
                  <Button ref={mergeTrigger} disabled={!canMerge || isMerging} onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMergeMenu(mergeMenu ? undefined : {
                      x: rect.right, y: Math.min(window.innerHeight, rect.bottom + 4), anchorTop: rect.top - 4, alignRight: true,
                    });
                  }}
                    aria-label="Choose merge method" aria-haspopup="menu" aria-expanded={!!mergeMenu}
                    className="border-l border-white/20 px-2 enabled:hover:bg-white/12 enabled:active:bg-white/20 focus-visible:ring-white/85">
                    <ArrowUp className="size-3 rotate-180" />
                  </Button>
                </div>
                {canMerge && mergeMenu && <ActionDropdown label="Merge method" position={mergeMenu}
                  aboveBrowser triggerRef={mergeTrigger} minWidth={192} initialFocus="selected"
                  onClose={() => setMergeMenu(undefined)}
                  items={MERGE_METHODS.map((method) => ({
                    label: method.label, selected: mergeMethod === method.value,
                    onSelect: () => setMergeMethod(method.value),
                  }))} />}
              </div>
            ))}
          </div>
        </div>
      </header>
      <div id={panelId} role="tabpanel" aria-labelledby={getSegmentedTabId(tabsId, tab)}
        className={"min-h-0 flex-1 overflow-y-auto noscrollbar" + (tab === "summary" ? " px-5 @min-[560px]:px-8 py-5" : "")}>
        {isError && !detail ? (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
            <PullRequest className="size-6 text-primary-400" />
            <Body size="sm">{needsConnection ? "Connect GitHub to view this pull request" : "Unable to load this pull request"}</Body>
            <Body size="xs" tone="secondary">
              {needsConnection ? "Add your GitHub connection in Settings to see changes, checks and comments."
                : "Check your connection and repository access, then try again."}
            </Body>
            <div className="flex gap-2">
              {needsConnection
                ? <Button variant="secondary" onClick={() => { void navigate("/settings?section=connections"); }}>Connect GitHub</Button>
                : <Button variant="secondary" onClick={refresh}>Try again</Button>}
              <Button variant="subtle" className="text-primary-700 dark:text-primary-300" onClick={() => { void window.api.shell.openExternal(url); }}>Open on GitHub</Button>
            </div>
          </div>
        ) : !detail ? (
          <div role="status" className="flex justify-center py-12"><Text size="xs" className="shine-text">Loading pull request…</Text></div>
        ) : (
          <>
            {isError && <Text as="p" size="xs" tone="warning" className="mb-4">Unable to refresh. Showing the last loaded pull request.</Text>}
            {tab === "changes" ? (active && <PrDiffView prRef={ref} />) : (
              <div className="space-y-6">
                <PrChecksCard detail={detail} active={active} />
                {active && detail.revision && <PullRequestMateReviews pr={ref} revision={detail.revision} selected={selectedReview} />}
                {hasConflicts && <Text as="p" size="xs" tone="danger">This pull request has merge conflicts.</Text>}
                <section aria-label="Pull request description" className="pb-2">
                  {detail.body.trim() ? <Markdown>{detail.body}</Markdown>
                    : <Text as="p" size="s" tone="subtle">No description provided.</Text>}
                </section>

            {detail.reviewThreads.length > 0 && (
              <div>
                <SectionHeading>
                  Review threads
                </SectionHeading>
                <div className="space-y-3">
                  {detail.reviewThreads.map((thread) => (
                    <div
                      key={thread.id}
                      className={`rounded-3xl px-4 py-3 glass-outline ${
                        thread.isResolved
                          ? "bg-primary/10 dark:bg-primary/3 opacity-70"
                          : "bg-primary/30 dark:bg-primary/5"
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-1.5">
                        <Text as="span" size="xxs" tone="muted" className="font-mono truncate">
                          {thread.path}
                          {thread.line != null ? `:${thread.line}` : ""}
                        </Text>
                        {thread.isResolved && (
                          <Text as="span" size="xxs" tone="subtle">
                            Resolved
                          </Text>
                        )}
                        {(thread.isResolved
                          ? thread.viewerCanUnresolve
                          : thread.viewerCanResolve) && (
                          <Button
                            variant="subtle"
                            disabled={!actions.can({ kind: "resolve", threadId: thread.id, resolved: !thread.isResolved })}
                            onClick={() =>
                              handleResolveThread(thread.id, !thread.isResolved)
                            }
                            className="ml-auto min-h-7 rounded-lg px-2 py-0.5 text-xxs text-primary-700 dark:text-primary-300"
                          >
                            {thread.isResolved ? "Unresolve" : "Resolve"}
                          </Button>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {thread.comments.map((comment) => (
                          <div
                            key={comment.id}
                            className="flex items-start gap-2"
                          >
                            <Avatar author={comment.author} />
                            <div className="min-w-0 flex-1">
                              <Text
                                as="span"
                                size="s"
                                tone="secondary"
                                weight="medium"
                                className="mr-1.5"
                              >
                                {comment.author?.login ?? "unknown"}
                              </Text>
                              <Markdown>{comment.body}</Markdown>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}


                <PrActivitySection prRef={ref} detail={detail} active={active} />
              </div>
            )}
          </>
        )}
      </div>
      {tab === "summary" && detail && (
        <div className="shrink-0 border-t border-primary-200/60 dark:border-primary-800/60 px-5 @min-[560px]:px-8 py-3">
          <div className="relative">
            <Textarea aria-label="Leave a comment" value={commentText}
              onChange={(event) => comment.edit(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void handleComment(); }
              }}
              placeholder="Leave a comment" rows={2}
              className="w-full resize-none rounded-2xl bg-primary-50/60 dark:bg-primary/3 glass-outline px-3 py-3 pr-12 text-s text-primary-900 dark:text-primary-100 placeholder:text-primary-500 outline-none focus-visible:ring-1 focus-visible:ring-accent" />
            <div className="absolute bottom-3 right-2">
              <SendButton loading={isCommenting} onSubmit={handleComment} disabled={!actions.can({ kind: "comment", body: commentText })} />
            </div>
          </div>
        </div>
      )}
    </div>
    </PullRequestActionsContext.Provider>
  );
}
