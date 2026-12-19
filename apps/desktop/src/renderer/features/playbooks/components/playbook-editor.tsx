import { nanoid } from "@reduxjs/toolkit";
import { useContext, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { shallowEqual } from "react-redux";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { isPlaybookTask, isTaskInput, playbookInProgress, samePlaybookAutomation, type Playbook, type PlaybookDraft, type PlaybookStep, type StartPlaybook } from "@mains/contracts/playbooks";
import { Body, Button, Modal, ModalHeader, Muted, toast } from "@/components/ui";
import { Clock, Close } from "@/components/ui/icons";
import { assistantsReadyForWork, errorText } from "@/features/assistants/lib/assistant-ui";
import { OpenSplitContext } from "@/components/layout/split/context";
import { COPY_FEEDBACK_DURATION_MS } from "@/hooks/use-copy-to-clipboard";
import { useModalViewTransition } from "@/hooks/use-modal-view-transition";
import { cn } from "@/lib/cn";
import { useAssistantOverviewQuery } from "@/lib/redux/api/assistantsApi";
import type { PlaybookTab, PlaybookTabPatch } from "@/lib/redux/slices/playbooksSlice";
import { useCreatePlaybookMutation, useDeletePlaybookMutation, useGetPlaybookRunQuery, useRetryPlaybookStepMutation, useRunPlaybookMutation, useSetPlaybookScheduleMutation } from "@/lib/redux/api/playbooksApi";
import { getTransport } from "@/lib/transport";
import { usePlaybookDraft } from "../hooks/use-playbook-draft";
import type { CanvasAddition } from "../hooks/use-playbook-viewport";
import { PLAYBOOKS_PATH, playbookHref } from "../lib/navigation";
import { ConditionModel } from "./condition-model";
import { useLazyGetAppSettingsQuery } from "@/lib/redux/api/appSettingsApi";
import { attachFiles, type FileSelection } from "../lib/files";
import { copyCanvasItems, pasteCanvasItems, type CanvasCopy, type CanvasPoint } from "../lib/canvas-copy";
import { arrangeCanvas } from "../lib/canvas-layout";
import { canvasLocks } from "../lib/canvas-locks";
import type { EditDirection, EditGroup, TabEdits } from "../lib/draft-edits";
import { addStep, openPorts, portLabel, removeStep, timeLabel, updateStep, type NewStepKind, type ParallelBranches } from "../lib/steps";
import { duplicatePlaybook, newPlaybook } from "../lib/templates";
import { ParallelBranchesDialog } from "./parallel-branches-dialog";
import { PlaybookCanvas } from "./playbook-canvas";
import { EditPlaybookButton, PlaybookActions } from "./playbook-header";
import { PlaybookHistory } from "./playbook-history";
import { PlaybookTitle } from "./playbook-title";
import { StepSettings } from "./step-settings";

const identity = ({ id, revision }: Playbook) => ({ id, revision });

export interface PlaybookEditorHandle {
  flush(): Promise<boolean>;
}

interface Props {
  ref: Ref<PlaybookEditorHandle>;
  book: Playbook;
  tabEdits: TabEdits;
  clipboard?: CanvasCopy;
  onCopy(item: CanvasCopy): void;
  accountId: string;
  tab?: PlaybookTab;
  onTabChange(patch: PlaybookTabPatch): void;
  onRemoved(): void;
  onPaneHistory?(id?: string): void;
}

function existingItems(draft: PlaybookDraft, ids: string[]) {
  return ids.filter(id => draft.steps.some(step => step.id === id) || draft.annotations?.some(item => item.id === id));
}

export function PlaybookEditor({ ref, book, accountId, tabEdits, clipboard, onCopy, tab, onTabChange, onRemoved, onPaneHistory }: Props) {
  const { currentData: overview } = useAssistantOverviewQuery(accountId);
  const mates = assistantsReadyForWork(overview);
  const editor = usePlaybookDraft(book, tabEdits);
  const typing = useRef<{ field: EventTarget; group: symbol } | null>(null);
  const { draft, dirty } = editor;
  const saved = editor.saved.revision > book.revision ? editor.saved : book;
  const selectedIds = existingItems(draft, tab?.selectedIds ?? []);
  const [copiedIds, setCopiedIds] = useState<string[]>();
  useEffect(() => {
    if (!copiedIds) return;
    const timer = setTimeout(() => setCopiedIds(undefined), COPY_FEEDBACK_DURATION_MS);
    return () => clearTimeout(timer);
  }, [copiedIds]);
  const selectedId = selectedIds.length === 1 ? selectedIds[0] : undefined;
  const select = (id?: string) => onTabChange({ selectedIds: id ? [id] : [] });
  const showGrid = tab?.showGrid ?? true;
  useLayoutEffect(() => {
    onTabChange({ title: draft.title.trim() || "Untitled playbook" });
  }, [draft.title, onTabChange]);
  // Keep a trailing space while the user is typing, even when autosave trims the stored name.
  const [editingName, setEditingName] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const removalDescriptionId = useId();
  const [busy, setBusy] = useState(false);
  const errorToast = useRef<string | null>(null);
  const clearError = useCallback(() => {
    if (errorToast.current) toast.dismiss(errorToast.current);
    errorToast.current = null;
  }, []);
  const showError = (message: string) => {
    clearError();
    errorToast.current = toast.error(message);
  };
  const [addition, setAddition] = useState<CanvasAddition>();
  const mounted = useRef(true);
  const lock = useRef(false);
  const navigate = useNavigate();
  const split = useContext(OpenSplitContext);
  const { key: routeKey } = useLocation();
  const [params] = useSearchParams();
  const history = onPaneHistory ? tab?.runId ?? null : params.get("history") || null;
  const locationKey = onPaneHistory ? history ?? book.id : routeKey;
  const latest = book.latest;
  const active = !!latest && playbookInProgress(latest.status);
  const runId = history ?? latest?.id;
  const query = useGetPlaybookRunQuery(runId ?? "", {
    skip: !runId, pollingInterval: active && latest?.id === runId ? 8000 : 0, skipPollingIfUnfocused: true,
    refetchOnMountOrArgChange: true,
  });
  const run = query.currentData?.playbookId === book.id ? query.currentData : null;
  // A link to an already open run should return to its result, even while inspecting an earlier step.
  const [inspection, setInspection] = useState<{ locationKey: string; id: string; followStep?: string }>();
  const inspected = (inspection?.locationKey === locationKey && (inspection.followStep
    ? run?.attempts.filter(item => item.stepId === inspection.followStep).at(-1)
    : run?.attempts.find(item => item.id === inspection.id)))
    || run?.attempts.filter(item => item.stepId === (onPaneHistory ? null : params.get("step"))).at(-1)
    || run?.attempts.find(item => item.status === "waiting" || item.status === "blocked")
    || run?.attempts.filter(item => item.status !== "skipped" && !item.trace?.late).at(-1);
  const inspect = (id: string, followStep?: string) => setInspection({ locationKey, id, followStep });
  const inspectStep = (id?: string) => {
    const attempt = run?.attempts.filter(item => item.stepId === id).at(-1);
    if (attempt) inspect(attempt.id);
  };
  const snapshot = history && run ? run.snapshot : null;
  const steps = snapshot?.steps ?? draft.steps;
  const locks = canvasLocks(steps, history ? undefined : draft.lockedIds);
  const selected = steps.find(step => step.id === selectedId);
  const expandButton = useRef<HTMLButtonElement>(null);
  const details = useModalViewTransition({ canOpen: !history });
  const expanded = details.modalProps.isOpen && !!selected;
  const previous = run?.snapshot.steps.find(step => !isTaskInput(step.kind) && step.links.some(edge => edge.to === selectedId));
  const currentResults = run && (history || !dirty && run.revision === saved.revision) ? run.attempts : [];
  const latestResults = [...new Map(currentResults.map(item => [item.stepId, item])).values()];
  const statuses = new Map(latestResults.map(item => [item.stepId, item.status]));
  const prior = currentResults.filter(item => item.stepId === previous?.id && item.status === "completed").at(-1);
  const sample = (currentResults.filter(item => item.stepId === selectedId && item.status !== "skipped").at(-1)?.input
    ?? (previous?.kind === "entry" ? prior?.input : prior?.result))?.slice(0, 12000);
  const routes = new Map(latestResults
    .filter(item => !item.trace?.late && (item.status !== "failed" || item.trace?.port === "fallback"))
    .map(item => [item.stepId, item.trace?.port]));
  const hasTrigger = draft.steps.some(step => step.kind === "entry" && (step.timing || step.webhook));
  const scheduled = saved.scheduledRevision != null;
  const unpublished = scheduled && (saved.hasUnpublishedChanges || (dirty && !samePlaybookAutomation(draft, saved)));
  const owner = useRef(getTransport());
  const alive = () => mounted.current && getTransport() === owner.current;
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearError(); };
  }, [clearError]);

  const visit = (id?: string) => {
    details.dismiss();
    setAddition(undefined);
    clearError();
    if (onPaneHistory) return onPaneHistory(id);
    navigate(playbookHref(book.id, id), { replace: true });
  };
  const perform = async (action: (current: Playbook) => Promise<void> | void) => {
    if (lock.current || !alive()) return false;
    lock.current = true;
    setBusy(true);
    clearError();
    try {
      const current = await editor.flush();
      if (!current || !alive()) return false;
      await action(current);
      return true;
    } catch (cause) {
      if (alive()) showError(errorText(cause));
      return false;
    } finally {
      lock.current = false;
      if (alive()) setBusy(false);
    }
  };
  useImperativeHandle(ref, () => ({ flush: () => perform(() => {}) }));
  const [retryStep] = useRetryPlaybookStepMutation();
  const [schedule] = useSetPlaybookScheduleMutation();
  const [runNow] = useRunPlaybookMutation();
  const [create] = useCreatePlaybookMutation();
  const [removeBook] = useDeletePlaybookMutation();
  const back = onPaneHistory ? undefined : () => perform(() => navigate(PLAYBOOKS_PATH));
  const createMate = overview && !mates.length
    ? () => void perform(() => navigate("/assistants?new=1"))
    : undefined;
  const createBook = (mode: "new" | "duplicate") => perform(async current => {
    const input = mode === "new" ? newPlaybook() : duplicatePlaybook(snapshot ?? current);
    const result = await create(input).unwrap();
    if (alive()) {
      if (split) split({ kind: "playbook", id: result.id, title: result.title });
      else navigate(playbookHref(result.id));
    }
  });
  const setSchedule = (enabled: boolean) => perform(async current => {
    const result = await schedule({ ...identity(current), enabled }).unwrap();
    if (alive()) editor.accept(result);
  });
  const execute = (options: Pick<StartPlaybook, "test" | "entryId">) => perform(async current => {
    const result = await runNow({ ...identity(current), requestId: nanoid(), ...options }).unwrap();
    if (alive()) {
      if (options.test) onTabChange({ stepTest: undefined });
      visit(result.id);
    }
  });
  const deletePlaybook = () => perform(async current => {
    const result = await removeBook(identity(current));
    if (result.error) throw result.error;
    if (alive()) onRemoved();
  });
  const moveEdit = (direction: EditDirection) => {
    if (history || lock.current || expanded || deleting || adding || promptModel) return;
    const next = editor.move(direction);
    clearError();
    setEditingName(null);
    setAddition(undefined);
    const remaining = existingItems(next, selectedIds);
    if (remaining.length !== selectedIds.length) onTabChange({ selectedIds: remaining });
  };
  const editSteps = (next: PlaybookStep[], group?: EditGroup) => {
    if (history || busy) return;
    clearError();
    editor.change({ ...draft, steps: next }, group);
  };
  const editStep = (item: PlaybookStep) => editSteps(updateStep(steps, item), typing.current?.group);
  const expand = (id: string, opener: HTMLButtonElement) => {
    expandButton.current = opener;
    select(id);
    details.expand();
  };
  const [getSettings] = useLazyGetAppSettingsQuery();
  const [promptModel, setPromptModel] = useState(false);
  const onFiles = (selection: FileSelection) => {
    if (history || busy) return;
    const targetId = selection.kind && !selection.replaceId ? selected?.id : selection.targetId;
    void perform(async current => {
      const next = await attachFiles(current.steps, { ...selection, targetId }, alive);
      const latest = await editor.flush();
      if (!latest || !alive()) return;
      if (latest.revision !== current.revision) throw new Error("The playbook changed during upload. Add the files again.");
      editor.change({ ...draft, steps: next });
      if (selection.kind && !selection.replaceId) setAddition({ ids: next.slice(current.steps.length).map(step => step.id) });
      if (!selection.replaceId) select(current.steps.find(s => s.id === targetId && isPlaybookTask(s))?.id ?? next.at(-1)?.id);
      await editor.flush();
    });
  };
  const [adding, setAdding] = useState<{ choose: "exit"; kind: NewStepKind } | { choose: "branches"; port?: string }>();
  const ports = selected ? openPorts(selected) : [];
  const add = (kind: NewStepKind, port?: string, branches?: ParallelBranches) => {
    if (!port && ports.length > 1 && kind !== "entry" && !(kind === "prompt" && isPlaybookTask(selected))) {
      setAdding({ choose: "exit", kind });
      return;
    }
    if (kind === "parallel" && !branches) {
      setAdding({ choose: "branches", port });
      return;
    }
    setAdding(undefined);
    try {
      const result = addStep(steps, kind, selected?.id, port ?? ports[0], locks.locked, branches);
      if (kind === "condition") void getSettings().then(({ data }) => {
        if (alive() && data && !data.playbookCondition) setPromptModel(true);
      });
      editSteps(result.steps);
      setAddition({ ids: result.steps.slice(steps.length).map(step => step.id) });
      select(selected ? result.id : undefined);
    } catch (cause) { showError(errorText(cause)); }
  };
  const remove = (ids: string[]) => {
    if (history || busy) return;
    const removable = ids.filter(id => !locks.protectedIds.has(id));
    if (!removable.length) return;
    details.dismiss();
    clearError();
    const next = removable.reduce((items, id) => items.some(step => step.id === id) ? removeStep(items, id) : items, steps);
    editor.change({ ...draft, steps: next, annotations: draft.annotations?.filter(item => !removable.includes(item.id)) });
    onTabChange({ selectedIds: ids.filter(id => locks.protectedIds.has(id)) });
  };
  const insertCopy = (copy?: CanvasCopy, point?: CanvasPoint) => {
    if (!copy || history || lock.current || expanded || deleting || adding || promptModel) return;
    try {
      const result = pasteCanvasItems(draft, copy, point);
      clearError();
      editor.change(result.draft);
      setAddition({ ids: result.ids, atPointer: !!point });
      onTabChange({ selectedIds: result.ids, pan: false });
    } catch (cause) { showError(errorText(cause)); }
  };

  const notice = editor.failure ? (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-s text-danger">
      <span className="min-w-0 flex-1 wrap-anywhere">{editor.failure}</span>
      <div className="flex w-full flex-wrap gap-1">
        <Button variant="ghost" onClick={() => void perform(() => {})}>Retry save</Button>
        <Button variant="ghost" onClick={() => {
          details.dismiss();
          editor.reload();
          setEditingName(null);
          clearError();
        }}>Discard local changes</Button>
      </div>
    </div>
  ) : !history && (unpublished || saved.scheduleError) ? (
    <div role="status" className="space-y-1 text-xs text-warning">
      {unpublished && <p>The published playbook is still active. {hasTrigger ? "Draft changes are separate." : "Pause to stop future runs."}</p>}
      {saved.scheduleError && <p>{saved.scheduleError}</p>}
    </div>
  ) : !history && saved.nextRunAt != null ? (
    <p className="flex items-center gap-1.5 text-xs text-primary-600 dark:text-primary-300">
      <Clock className="size-3.5" />Next run · {timeLabel(saved.nextRunAt)}
    </p>
  ) : null;

  return <div className="flex h-full min-h-0 flex-col text-primary-900 dark:text-primary-100"
    onChangeCapture={event => {
      const field = event.target;
      if (field === typing.current?.field) return;
      typing.current = field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type !== "file")
        ? { field, group: Symbol() } : null;
    }}
    onBlurCapture={() => { typing.current = null; }}
    onClickCapture={event => { if (event.target !== typing.current?.field) typing.current = null; }}>
    <PlaybookCanvas key={`canvas:${history ?? "draft"}`} steps={steps} routes={routes} statuses={statuses} mates={overview?.assistants ?? []}
      controls={history ? <EditPlaybookButton onClick={() => visit()} /> :
        <PlaybookActions busy={busy} active={active} steps={steps} mates={mates} hasHistory={!!latest}
          scheduled={scheduled} canSchedule={hasTrigger && (!scheduled || unpublished)} hasLiveWebhook={saved.liveWebhookEntryIds.length > 0}
          needsReview={latest?.status === "waiting"}
          onHistory={() => latest && void perform(() => visit(latest.id))} onSchedule={setSchedule}
          onRun={entryId => void execute({ entryId })} onError={showError} />}
      retryOutput={history && run && (run.status === "partial" || run.status === "failed") ? id => {
        const failed = currentResults.filter(a => a.stepId === id).at(-1);
        if (failed?.status !== "failed") return;
        inspect(failed.id, failed.stepId);
        void perform(() => retryStep({runId: run.id, attemptId: failed.id}).unwrap());
      } : undefined}
      tab={tab} onTabChange={onTabChange}
      cardEditor={history ? undefined : { mates, onCreateMate: createMate, onEdit: editStep, onSelect: select, onExpand: expand,
        published: scheduled && !unpublished, webhookEntryIds: saved.webhookEntryIds, liveWebhookEntryIds: saved.liveWebhookEntryIds }}
      stepExpanded={expanded} history={!!history} busy={busy} showGrid={showGrid} notice={expanded ? null : notice}
      selectedIds={history ? (inspected ? [inspected.stepId] : []) : selectedIds} addition={history ? undefined : addition}
      annotations={history ? [] : draft.annotations ?? []}
      groups={history ? [] : draft.groups ?? []}
      locks={locks}
      selectionCopied={shallowEqual(copiedIds, selectedIds)}
      onCopy={ids => {
        const copy = copyCanvasItems(draft, ids);
        if (!copy) return;
        onCopy(copy);
        setCopiedIds(ids.length > 1 ? [...ids] : undefined);
      }}
      onPaste={clipboard ? point => insertCopy(clipboard, point) : undefined}
      onDuplicate={ids => insertCopy(copyCanvasItems(draft, ids))}
      onUndo={editor.canUndo ? () => moveEdit("undo") : undefined}
      onRedo={editor.canRedo ? () => moveEdit("redo") : undefined}
      onChange={(patch, group) => {
        if (history || busy) return;
        clearError();
        editor.change({ ...draft, ...patch }, group ?? typing.current?.group);
      }}
      titleBar={<PlaybookTitle title={history ? snapshot?.title ?? book.title : editingName ?? draft.title}
        readOnly={!!history} busy={busy} active={active} onBack={back}
        showGrid={showGrid} onToggleGrid={() => onTabChange({ showGrid: !showGrid })}
        onNew={() => void createBook("new")} onRemove={() => setDeleting(true)}
        onDuplicate={history && (!snapshot || run?.source === "test") ? undefined : () => void createBook("duplicate")}
        onRename={title => {
          setEditingName(title);
          if (title != null) editor.change({ ...draft, title }, typing.current?.group);
        }} />}
      onSelect={ids => history ? inspectStep(ids[0]) : onTabChange({ selectedIds: ids })}
      onDismiss={() => history ? visit() : select(undefined)}
      onAdd={add} onFiles={onFiles} onArrange={() => {
        if (history || busy) return;
        clearError();
        editor.change(arrangeCanvas(draft));
      }} onRemove={remove}>
      {history && (run ? <PlaybookHistory key={locationKey} book={book} run={run} mates={overview?.assistants ?? []}
        inspected={inspected} onInspect={inspect} onChoose={visit} onClose={() => visit()} /> :
        <div className="flex items-center justify-between gap-2 p-4 text-s">
          <span>{query.isFetching ? "Loading run…" : "Run unavailable"}</span>
          {query.isError && <Button variant="ghost" onClick={() => void query.refetch()}>Retry</Button>}
          <Button variant="icon" aria-label="Close run history" onClick={() => visit()}><Close /></Button>
        </div>)}
    </PlaybookCanvas>
    {expanded && <Modal {...details.modalProps} backdrop="command" viewTransitionName="playbook-step"
      onClose={() => details.collapse()} returnFocusRef={expandButton}
      className={cn("max-h-[min(48rem,80dvh)] w-full text-primary-900 dark:text-primary-100", selected.kind === "entry" ? "max-w-156" : "max-w-lg")}>
      <div inert={busy} className="flex min-h-0 flex-col">
        <StepSettings step={selected} onFiles={onFiles} steps={steps} mates={mates} onCreateMate={createMate} sample={sample} busy={active || busy} saved={saved}
          onOpenRun={id => void perform(() => visit(id))}
          stepTest={tab?.stepTest} onTestChange={stepTest => onTabChange({ stepTest })}
          notice={editor.failure ? notice : null} onChange={editStep}
          onClose={() => details.collapse()} onRemove={locks.protectedIds.has(selected.id) ? undefined : () => remove([selected.id])}
          onTest={test => void execute({ test })} />
      </div>
    </Modal>}
    {promptModel && <ConditionModel onClose={() => setPromptModel(false)} />}
    {adding?.choose === "branches" && <ParallelBranchesDialog onClose={() => setAdding(undefined)}
      onAdd={branches => add("parallel", adding.port, branches)} />}
    {adding?.choose === "exit" && selected && <Modal isOpen onClose={() => setAdding(undefined)} className="w-full max-w-sm text-primary-900 dark:text-primary-100">
      <ModalHeader onClose={() => setAdding(undefined)}>Choose an exit</ModalHeader>
      <div className="flex min-h-0 flex-col gap-1 overflow-y-auto px-6 pb-5">
        {ports.map(port => <Button key={port} variant="ghost" className="justify-start" onClick={() => add(adding.kind, port)}>
          {portLabel(selected, port)}
        </Button>)}
      </div>
    </Modal>}
    {deleting && <Modal isOpen onClose={() => setDeleting(false)} className="w-full max-w-sm" aria-describedby={removalDescriptionId}>
      <ModalHeader onClose={() => setDeleting(false)}>
        <Body as="h2" weight="medium">Remove playbook?</Body>
      </ModalHeader>
      <div className="space-y-5 px-6 pb-5">
        <Muted id={removalDescriptionId} size="s" className="wrap-anywhere">
          This removes <Body as="span" size="inherit" weight="medium">“{draft.title}”</Body>, its triggers and run history. Chats and Atlas pages will stay available.
        </Muted>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleting(false)}>Cancel</Button>
          <Button variant="danger" disabled={busy || active} onClick={() => { setDeleting(false); void deletePlaybook(); }}>Remove</Button>
        </div>
      </div>
    </Modal>}
  </div>;
}
