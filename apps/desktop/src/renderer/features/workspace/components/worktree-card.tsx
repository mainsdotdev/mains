import { useId, useLayoutEffect, useRef } from "react";
import type { WorktreeSummary } from "@mains/contracts/workspace-intake";
import { Button, SquareSpinner, toast } from "@/components/ui";
import { ArrowUp, Check, Close, Warning, Worktree } from "@/components/ui/icons";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useCancelWorktreeMutation, useRetryWorkspaceSetupMutation, useWorktreeProgressQuery, workspaceApi } from "@/lib/redux/api/workspaceApi";
import type { Workspace } from "../types";
import { ToolCollapse, ToolHeader, ToolOutputBody } from "./tools/_shared";

function WorktreeDetails({ summary, path, output, id, inset }: {
  summary: WorktreeSummary; path?: string; output?: string; id: string; inset: boolean;
}) {
  const log = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [output, summary.result]);
  const lines = [
    `Source: ${summary.baseBranch}${summary.head ? ` @ ${summary.head.slice(0, 8)}` : ""}`,
    summary.branch && `Branch: ${summary.branch}`,
    summary.includeChanges ? (summary.result ? "Local changes included" : "Including local changes") : "Local changes excluded",
    path && `Worktree: ${path}`,
    summary.setup === "none" ? "No setup script configured" :
      summary.setup === "parallel" ? "Setup started in parallel" : summary.setup === "wait" ? "Setup before agent launch" : null,
    output?.trimEnd(),
    summary.result === "ready" ? "Worktree ready" : summary.result === "failed" ? "Setup failed" :
      summary.result === "canceled" ? "Setup canceled" : null,
  ];
  return (
    <div className={inset ? "mt-1 rounded-md bg-primary p-2 dark:bg-primary-950/50" : undefined}>
      <pre
        ref={log}
        id={id}
        onScroll={(event) => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 12;
        }}
        className="noscrollbar max-h-45 min-w-0 overflow-auto overscroll-contain font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere select-text text-primary-800 dark:text-primary-200"
      >
        {lines.filter(Boolean).join("\n")}
      </pre>
    </div>
  );
}

const steps = ["Preparing workspace", "Checking out files", "Setting up environment"];

function WorktreeSteps({ current }: { current: number }) {
  return (
    <ol role="status" className="space-y-1">
      {steps.map((step, index) => (
        <li key={step} aria-current={index === current ? "step" : undefined}
          className={`flex items-center gap-1.5 py-0.5 ${index === current
            ? "text-primary-950 dark:text-primary" : index < current
              ? "text-primary-600 dark:text-primary-300" : "text-primary-500 dark:text-primary-400"}`}>
          <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
            {index < current ? <Check className="size-3.5" /> : index === current
              ? <SquareSpinner className="size-3" />
              : <span className="size-1.5 rounded-full bg-current opacity-50" />}
          </span>
          {step}
        </li>
      ))}
    </ol>
  );
}

export type WorktreeView = "auto" | "details" | "collapsed";

interface CardProps {
  summary: WorktreeSummary;
  pending: boolean;
  workspace: Workspace | null;
  readOnly: boolean;
  showPreparing: boolean;
  view: WorktreeView;
  onViewChange: (view: WorktreeView) => void;
}

export function WorktreeCard({ summary, pending, workspace, readOnly, showPreparing, view, onViewChange }: CardProps) {
  const id = useId();
  const expanded = view === "details";
  const { workspaceId } = summary;
  const owner = workspace?.id === workspaceId ? workspace : null;
  const setup = owner?.setup;
  const request = { workspaceId, accountId: workspace?.accountId ?? "", details: expanded };
  const skip = readOnly || !workspace || (!pending && !owner) || (!expanded && !setup && summary.result === "ready");
  // Poll only while this checkout is live. Closing details drops the output
  // subscription, and a historical card needs just its stored summary.
  const { currentData: cached } = workspaceApi.endpoints.worktreeProgress.useQueryState(request, { skip });
  const polling = pending || (cached ? cached.stage !== "finished" : setup?.state === "running");
  const { currentData, data, isError, isFetching } = useWorktreeProgressQuery(request, {
    skip, pollingInterval: polling ? (cached ? 600 : 200) : 0, refetchOnMountOrArgChange: true,
  });
  const progress = skip ? undefined : currentData === undefined && data?.workspaceId === workspaceId ? data : currentData;
  const state = progress ?? summary;
  const [cancel, cancelState] = useCancelWorktreeMutation();
  const [retry, retryState] = useRetryWorkspaceSetupMutation();

  const cancelJob = async () => {
    if (!progress) return;
    try {
      await cancel({ accountId: request.accountId, workspaceId, attemptId: progress.attemptId }).unwrap();
    } catch (error) {
      toast.error(extractErrorMessage(error, "Could not cancel setup."));
    }
  };
  const retrySetup = async () => {
    if (!setup) return;
    try {
      await retry({ workspaceId, attemptId: setup.attemptId }).unwrap();
    } catch (error) {
      toast.error(extractErrorMessage(error, "Could not retry setup."));
    }
  };

  // A short gap between the prompt and workspace refresh should not flash a
  // completed title while the first status read is still in flight.
  const loadingSetup = isFetching && !summary.result && summary.setup === "parallel" && currentData === undefined;
  const stage = progress?.stage ?? (setup?.state === "running" || loadingSetup ? "setup" : pending ? "preparing" : "finished");
  const running = stage !== "finished";
  const currentStep = showPreparing || stage === "preparing" ? 0 : stage === "checkout" ? 1 : 2;
  const canceling = cancelState.isLoading || progress?.canceling ||
    (cancelState.data && progress?.attemptId === cancelState.originalArgs?.attemptId);
  const failed = state.result === "failed" || state.result === "canceled";
  const canRetry = !readOnly && failed && setup?.state === "failed" && setup.attemptId === progress?.attemptId;
  const title = running ? "Creating a worktree" : state.result === "failed" ? "Worktree created · Setup failed"
    : state.result === "canceled" ? "Worktree created · Setup canceled" : "Worktree created";
  const open = running ? view !== "collapsed" : expanded;
  const toggleDetails = () => onViewChange(expanded ? "auto" : "details");
  const toggleBody = () => {
    if (running) onViewChange(open ? "collapsed" : "auto");
    else toggleDetails();
  };
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2">
        <div className="min-w-0 flex-auto">
          <ToolHeader
            icon={failed ? <Warning className="size-4 text-warning" aria-hidden /> : running && !open
              ? <SquareSpinner className="mx-0.5 size-3" /> : <Worktree className="size-4" aria-hidden />}
            verb={title}
            hasDetails
            isExpanded={open}
            onToggle={toggleBody}
          />
        </div>
        {canRetry && <Button variant="ghost" className="min-h-6 px-2 py-0.5 text-xs" isLoading={retryState.isLoading} onClick={retrySetup}>Retry setup</Button>}
      </div>
      <ToolCollapse isExpanded={open}>
        <ToolOutputBody as="div" className="max-h-none font-sans text-s">
          {running && (
            <>
              <WorktreeSteps current={currentStep} />
              <div className="mt-1.5 flex items-center justify-between gap-2 text-primary-600 dark:text-primary-400">
                <Button className="flex items-center gap-1.5 rounded-md py-0.5 hover:text-primary-950 dark:hover:text-primary"
                  aria-expanded={expanded} aria-controls={id} onClick={toggleDetails}>
                  <ArrowUp aria-hidden className={`size-4 transition-transform duration-200 ${expanded ? "rotate-180" : "rotate-90"}`} />
                  {expanded ? "Less details" : "More details"}
                </Button>
                {!readOnly && !isError && <Button className="flex items-center gap-1 rounded-md py-0.5 hover:text-primary-950 dark:hover:text-primary"
                  title={state.setup === "parallel" ? "Cancel setup and keep the agent running" : "Cancel worktree preparation"}
                  disabled={!progress || canceling} onClick={cancelJob}>
                  <Close aria-hidden className="size-3.5" />{canceling ? "Canceling…" : "Cancel"}
                </Button>}
              </div>
            </>
          )}
          <ToolCollapse isExpanded={expanded}>
            <WorktreeDetails id={id} summary={state} inset={running}
              path={progress?.rootPath ?? (!readOnly ? owner?.rootPath : undefined)} output={currentData?.output} />
          </ToolCollapse>
        </ToolOutputBody>
      </ToolCollapse>
    </div>
  );
}
