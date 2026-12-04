import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Branch, Maximize, Minimize, PullRequest } from "@/components/ui/icons";
import {
  Input,
  Button,
  Modal,
  ModalHeader,
  Select,
  Text,
  toast,
  type SelectOption,
} from "@/components/ui";
import {
  useCreatePrGitFlowMutation,
  useGeneratePrBodyGitFlowMutation,
  useGetWorkspaceQuery,
  useListProjectBranchesQuery,
} from "@/lib/redux/api";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { PanelItem, PanelCollapse, PANEL_ROW_X } from "../panel-item";
import { CheckboxOption, ShinePlaceholder } from "./controls";
import { PrDescriptionEditor } from "./pr-description-editor";
import { usePrAttachments } from "../../../hooks/use-pr-attachments";
import { withPrAttachments } from "../../../lib/pr-attachment-upload";
import { removePrMedia, stagePrMediaReferences, type PrEditorSelection } from "../../../lib/pr-media-markdown";
import type { GitActionsPanel } from "./use-git-actions-panel";
import { useOpenPullRequest } from "@/features/pull-requests/hooks/use-open-pull-request";

const PR_VIEW_TRANSITION_NAME = "pr-editor";

interface PrViewTransition {
  finished: Promise<void>;
  skipTransition(): void;
}

// Declare the optional browser API for editors with older DOM typings.
type TransitionDocument = Document & {
  startViewTransition?: (update: () => void) => PrViewTransition;
};

/**
 * Open a pull request from the checked-out branch. Offered only when the repo
 * has a remote; the Publish section takes this slot when it doesn't.
 */
export function PrSection({
  panel,
  providerId,
  onClose,
  onEditorOpenChange,
  onEditorTransitionEnd,
}: {
  panel: GitActionsPanel;
  providerId?: string;
  /** Closes the whole panel — a created PR dismisses it. */
  onClose: () => void;
  onEditorOpenChange: (open: boolean, transitioning: boolean) => void;
  onEditorTransitionEnd: () => void;
}) {
  const openPullRequest = useOpenPullRequest();
  const {
    workspaceId,
    status,
    isDefaultBranch,
    pending,
    begin,
    busy,
    isSectionOpen,
    toggleSection,
  } = panel;
  const isOpen = isSectionOpen("pr");

  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prDraft, setPrDraft] = useState(false);
  const [editorPhase, setEditorPhase] = useState<"closed" | "preparing" | "open" | "closing">("closed");
  const browserReady = useSuppressBrowserView(editorPhase !== "closed", true);
  const [descriptionMode, setDescriptionMode] = useState<"write" | "preview">("write");
  const discardMediaReferences = useCallback((ids: string[]) => {
    setPrBody((body) => ids.reduce((next, id) => removePrMedia(next, id), body));
  }, []);
  const media = usePrAttachments(workspaceId, discardMediaReferences);
  const descriptionSelection = useRef<PrEditorSelection>({ value: "", start: 0, end: 0 });
  const sendingRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const viewTransitionRef = useRef<PrViewTransition | null>(null);
  const cancelEditorTransition = useCallback(() => {
    const transition = viewTransitionRef.current;
    viewTransitionRef.current = null;
    transition?.skipTransition();
  }, []);
  useLayoutEffect(() => cancelEditorTransition, [cancelEditorTransition]);
  /**
   * The base picked in this form. Empty means "whatever the workspace resolves
   * to" — the form doesn't pin a branch the user never touched, so a workspace
   * whose base changes underneath still opens against the right target.
   */
  const [pickedBase, setPickedBase] = useState("");

  // Same source as the branch row: the project's repo, whose refs a worktree
  // workspace shares. Scoped to the row being open — `git branch` isn't free.
  const { data: workspace } = useGetWorkspaceQuery(workspaceId);
  const projectId = workspace?.projectId ?? null;
  const { data: branchNames } = useListProjectBranchesQuery(projectId!, {
    skip: !projectId || !isOpen,
  });

  const headBranch = status?.branch ?? "";
  const resolvedBase = status?.baseBranch ?? "";
  // A pick that has become the checked-out branch is no pick at all: the branch
  // row can move HEAD while this form is open, and the select drops the head
  // from its options — the value it sends has to drop it too.
  const base = (pickedBase !== headBranch ? pickedBase : "") || resolvedBase;

  const baseOptions = useMemo(() => {
    const names = (branchNames ?? []).filter((name) => name !== headBranch);
    // The resolved base is what we default to, so it has to be selectable even
    // when it isn't in the list — it can live only on the remote, and the list
    // is still empty while the branches load.
    if (resolvedBase && resolvedBase !== headBranch && !names.includes(resolvedBase)) {
      names.unshift(resolvedBase);
    }
    // Only the closed trigger spells out the direction — `main ← dev`. In the
    // open list every row would repeat the same head branch, and the list is
    // already unambiguously a list of targets.
    const withHead = (target: string) =>
      headBranch ? `${target} ← ${headBranch}` : target;
    // The glyph rides the trigger only: down a list of nothing but branches it
    // distinguishes no row from another.
    const options: SelectOption[] = names.map((name) => ({
      value: name,
      label: name,
      selectedLabel: withHead(name),
      selectedIcon: <Branch className="size-3.5 shrink-0" />,
    }));
    // Nothing resolved: `gh` falls back to the remote's default branch, and
    // this entry says so rather than pretending a branch was chosen.
    if (!resolvedBase) {
      options.unshift({
        value: "",
        label: "Repository default",
        selectedLabel: withHead("Repository default"),
        selectedIcon: <Branch className="size-3.5 shrink-0" />,
        description: "Whatever the remote calls its default branch",
      });
    }
    return options;
  }, [branchNames, headBranch, resolvedBase]);

  const [createPrGitFlow] = useCreatePrGitFlowMutation();
  const [generatePrBody, { isLoading: generatingPr }] =
    useGeneratePrBodyGitFlowMutation();

  const draftRef = useRef("");
  useLayoutEffect(() => { draftRef.current = JSON.stringify([prTitle, prBody, base, headBranch]); }, [prTitle, prBody, base, headBranch]);
  /** Explicit generation for the PR form — fills title + body. */
  const handleGeneratePr = useCallback(() => {
    if (!providerId || generatingPr || busy || sendingRef.current) return;
    const lease = begin("generatePr", JSON.stringify([base, providerId]));
    if (!lease) return;
    const draft = draftRef.current;
    // Against the chosen base, so the description matches the PR's own diff.
    generatePrBody({ workspaceId, providerId, base: base || undefined })
      .unwrap()
      .then((generated) => {
        if (!lease.current() || draftRef.current !== draft) return;
        setPrTitle(generated.title);
        setPrBody(generated.body);
      })
      .catch((err) => { if (lease.current()) toast.error(extractErrorMessage(err, "Failed to generate the PR description.")); })
      .finally(() => lease.finish(true));
  }, [workspaceId, providerId, generatingPr, generatePrBody, base, busy, begin]);

  const handleCreatePr = useCallback(async () => {
    if (busy || generatingPr || sendingRef.current) return;
    const lease = begin("pr", JSON.stringify([prTitle.trim(), prBody, base, prDraft, providerId, media.assets.map((asset) => asset.id)]));
    if (!lease) return;
    sendingRef.current = true;
    let accepted = false;
    const toastId = toast.loading("Creating pull request…");
    try {
      const result = await withPrAttachments(workspaceId, media.assets.map((asset) => asset.file), (attachmentIds) => createPrGitFlow({
        workspaceId,
        operationId: lease.operationId,
        title: prTitle.trim() || undefined,
        body: stagePrMediaReferences(prBody, media.assets.map((asset) => asset.id), attachmentIds).trim() || undefined,
        base: base || undefined,
        draft: prDraft,
        providerId,
        ...(attachmentIds.length ? { attachmentIds } : {}),
      }).unwrap(), (message) => { if (lease.current()) toast.loading(message, { id: toastId }); }, lease.signal, lease.operationId);
      accepted = true;
      if (!lease.current()) return;
      if (result.warning) toast(`Pull request created. ${result.warning}`, { id: toastId, duration: 12_000 });
      else toast.success("Pull request created", { id: toastId });
      media.clear();
      cancelEditorTransition();
      setEditorPhase("closed");
      onClose();
      if (result.url && !openPullRequest(result.url)) void window.api.shell.openExternal(result.url);
    } catch (err) {
      if (!lease.current()) return;
      toast.error(extractErrorMessage(err, "Failed to create PR"), {
        id: toastId,
      });
    } finally {
      sendingRef.current = false;
      if (!lease.current()) toast.dismiss(toastId);
      lease.finish(accepted);
    }
  }, [
    workspaceId,
    busy,
    generatingPr,
    media,
    begin,
    createPrGitFlow,
    prTitle,
    prBody,
    prDraft,
    base,
    providerId,
    cancelEditorTransition,
    onClose,
    openPullRequest,
  ]);

  const moveEditor = useCallback(
    (open: boolean) => {
      cancelEditorTransition();
      const update = (transitioning: boolean) => {
        setEditorPhase(open ? "open" : transitioning ? "closing" : "closed");
        onEditorOpenChange(open, transitioning);
      };
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const transitionDocument = document as TransitionDocument;
      if (typeof transitionDocument.startViewTransition !== "function" || reducedMotion) {
        update(false);
        return;
      }

      const transition = transitionDocument.startViewTransition(() => {
        if (viewTransitionRef.current === transition) flushSync(() => update(true));
      });
      viewTransitionRef.current = transition;
      const finish = () => {
        if (viewTransitionRef.current !== transition) return;
        viewTransitionRef.current = null;
        if (!open) setEditorPhase("closed");
        onEditorTransitionEnd();
      };
      void transition.finished.then(finish, finish);
    },
    [cancelEditorTransition, onEditorOpenChange, onEditorTransitionEnd],
  );

  const resetEditor = useCallback(() => {
    if (editorPhase === "closed") return;
    cancelEditorTransition();
    setEditorPhase("closed");
    if (editorPhase !== "preparing") onEditorOpenChange(false, false);
  }, [editorPhase, cancelEditorTransition, onEditorOpenChange]);

  useLayoutEffect(() => {
    if (editorPhase === "closed") return;
    if (!isOpen || isDefaultBranch) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Retire the editor before another view transition can capture it.
      resetEditor();
      if (isOpen) toggleSection("pr");
    } else if (editorPhase === "preparing" && browserReady && !viewTransitionRef.current) {
      // The native browser frame must be ready before the transition captures either surface.
      moveEditor(true);
    }
  }, [editorPhase, isOpen, isDefaultBranch, browserReady, resetEditor, moveEditor, toggleSection]);

  const expandEditor = () => {
    if (editorPhase === "closed") setEditorPhase("preparing");
    else if (editorPhase === "closing") moveEditor(true);
  };
  const closeEditor = () => moveEditor(false);
  const isModalOpen = editorPhase === "open" && isOpen && !isDefaultBranch;

  // The same controlled fields move between the compact panel and the dialog.
  // Their values stay in PrSection, so closing the dialog keeps the draft.
  const renderFields = (expanded: boolean) => (
    <div
      className={
        expanded
          ? "flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5"
          : `space-y-2 pt-2 pb-1 ${PANEL_ROW_X}`
      }
    >
      <div className="space-y-1.5">
        <Text
          as="span"
          size={expanded ? "sm" : "xs"}
          tone={expanded ? "muted" : "subtle"}
          weight={expanded ? "medium" : undefined}
          className="block truncate"
        >
          Open the pull request into
        </Text>
        <Select
          value={base}
          animationDirection="down"
          options={baseOptions}
          onChange={setPickedBase}
          disabled={busy || generatingPr}
          size={expanded ? "md" : "sm"}
          placeholder="Repository default"
          aria-label="Base branch"
        />
      </div>
      <div className={expanded ? "space-y-2" : ""}>
        {expanded && (
          <Text as="span" size="sm" tone="muted" weight="medium" className="block">
            Title
          </Text>
        )}
        <div className="relative">
          <Input
            ref={expanded ? titleInputRef : undefined}
            type="text"
            aria-label="Pull request title"
            value={prTitle}
            disabled={busy || generatingPr}
            onChange={(e) => setPrTitle(e.target.value)}
            placeholder={generatingPr ? "" : "PR title (leave blank to auto generate)…"}
            className={expanded ? "w-full text-sm" : "w-full text-xs"}
          />
          {generatingPr && !prTitle && (
            <ShinePlaceholder size={expanded ? "sm" : "xs"}>
              Generating PR title…
            </ShinePlaceholder>
          )}
        </div>
      </div>
      <div className={expanded ? "flex min-h-64 flex-1 flex-col gap-2" : ""}>
        {expanded && (
          <Text as="span" size="sm" tone="muted" weight="medium" className="block">
            Description
          </Text>
        )}
        <PrDescriptionEditor value={prBody} onChange={setPrBody} expanded={expanded}
          disabled={busy || generatingPr} generating={generatingPr} onGenerate={handleGeneratePr}
          assets={media.assets} onAddFiles={media.add} selectionRef={descriptionSelection}
          onRemoveFile={media.remove}
          mode={descriptionMode} onModeChange={setDescriptionMode}
          tabAction={!expanded && (
            <Button
              variant="icon" iconSize="sm"
              ref={expandButtonRef}
              onClick={expandEditor}
              disabled={!isOpen || isDefaultBranch}
              aria-label="Expand PR view"
              aria-haspopup="dialog"
              tooltip="Expand PR view"
              tooltipPosition="top-left"
            >
              <Maximize aria-hidden="true" className="size-4" />
            </Button>
          )} />
      </div>
    </div>
  );

  return (
    <>
      <PanelItem
        icon={<PullRequest className="size-4" />}
        label="Create pull request"
        expandable
        expanded={isOpen}
        onClick={() => {
          resetEditor();
          toggleSection("pr");
        }}
        disabled={isDefaultBranch}
        title={
          isDefaultBranch
            ? "Already on the default branch — nothing to open a PR from."
            : undefined
        }
      />
      <PanelCollapse
        isOpen={isOpen}
        viewTransitionName={!isModalOpen ? PR_VIEW_TRANSITION_NAME : undefined}
      >
        {renderFields(false)}
        <div className={PANEL_ROW_X}>
          <CheckboxOption
            checked={prDraft}
            disabled={busy || generatingPr}
            onChange={() => setPrDraft((v) => !v)}
            className="mb-1"
          >
            Create as draft
          </CheckboxOption>
        </div>
        <PanelItem
          icon={<PullRequest className="size-4" />}
          label="Create pull request"
          onClick={handleCreatePr}
            disabled={busy || generatingPr}
          loading={pending === "pr"}
        />
      </PanelCollapse>
      <Modal
        isOpen={isModalOpen}
        onClose={closeEditor}
        initialFocusRef={titleInputRef}
        returnFocusRef={expandButtonRef}
        motion={
          typeof (document as TransitionDocument).startViewTransition === "function" ||
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
            ? "none"
            : "command"
        }
        viewTransitionName={PR_VIEW_TRANSITION_NAME}
        suppressBrowserView={false}
        className="h-176 w-full max-w-3xl text-primary-900 dark:text-primary-100 rounded-3xl"
      >
        <ModalHeader
          onClose={closeEditor}
          closeIcon={<Minimize aria-hidden="true" className="size-4.5 text-primary-500" />}
          closeLabel="Minimize PR view"
        >
          <PullRequest aria-hidden="true" className="size-4 shrink-0 text-primary-600 dark:text-primary-400" />
          <Text as="h3" size="base" tone="contrast" weight="medium">
            Create pull request
          </Text>
        </ModalHeader>
        {isModalOpen && renderFields(true)}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-6 py-4 ">
          <CheckboxOption
            checked={prDraft}
            disabled={busy || generatingPr}
            onChange={() => setPrDraft((v) => !v)}
          >
            Create as draft
          </CheckboxOption>
          <div className="ml-auto flex items-center gap-2">

            <Button
              variant="primary"
              onClick={handleCreatePr}
              disabled={busy || generatingPr}
              isLoading={pending === "pr"}
            >
              Create pull request
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
