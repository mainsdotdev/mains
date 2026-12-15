import { nanoid } from "@reduxjs/toolkit";
import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { playbookInProgress, samePlaybookAutomation, type Playbook, type PlaybookStep, type StartPlaybook } from "@mains/contracts/playbooks";
import { Body, Button, Modal, ModalHeader, Muted } from "@/components/ui";
import { Clock, Close } from "@/components/ui/icons";
import { assistantsReadyForWork, errorText } from "@/features/assistants/lib/assistant-ui";
import { useModalViewTransition } from "@/hooks/use-modal-view-transition";
import { cn } from "@/lib/cn";
import { useAssistantOverviewQuery } from "@/lib/redux/api/assistantsApi";
import type { PlaybookTab, PlaybookTabPatch } from "@/lib/redux/slices/playbooksSlice";
import { useCreatePlaybookMutation, useDeletePlaybookMutation, useGetPlaybookRunQuery, useRunPlaybookMutation, useSetPlaybookScheduleMutation } from "@/lib/redux/api/playbooksApi";
import { getTransport } from "@/lib/transport";
import { usePlaybookDraft } from "../hooks/use-playbook-draft";
import { PLAYBOOKS_PATH, playbookHref } from "../lib/navigation";
import { addStep, arrange, removeStep, timeLabel } from "../lib/steps";
import { duplicatePlaybook, newPlaybook } from "../lib/templates";
import { PlaybookCanvas } from "./playbook-canvas";
import { EditPlaybookButton, PlaybookActions } from "./playbook-header";
import { PlaybookHistory } from "./playbook-history";
import { PlaybookTitle } from "./playbook-title";
import { StepSettings } from "./step-settings";

const identity = ({ id, revision }: Playbook) => ({ id, revision });

export interface PlaybookEditorHandle {
  beforeLeave(action: () => void): void;
}

interface Props {
  ref: Ref<PlaybookEditorHandle>;
  book: Playbook;
  accountId: string;
  tab?: PlaybookTab;
  onTabChange(patch: PlaybookTabPatch): void;
  onRemoved(): void;
}

export function PlaybookEditor({ ref, book, accountId, tab, onTabChange, onRemoved }: Props) {
  const { currentData: overview } = useAssistantOverviewQuery(accountId);
  const mates = assistantsReadyForWork(overview);
  const editor = usePlaybookDraft(book);
  const { draft, dirty } = editor;
  const saved = editor.saved.revision > book.revision ? editor.saved : book;
  const selectedId = tab?.selectedId;
  const select = (id?: string) => onTabChange({ selectedId: id });
  const showGrid = tab?.showGrid ?? true;
  useLayoutEffect(() => {
    onTabChange({ title: draft.title.trim() || "Untitled playbook" });
  }, [draft.title, onTabChange]);
  // Keep a trailing space while the user is typing, even when autosave trims the stored name.
  const [editingName, setEditingName] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const removalDescriptionId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const lock = useRef(false);
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const [params] = useSearchParams();
  const history = params.get("history") || null;
  const latest = book.latest;
  const active = !!latest && playbookInProgress(latest.status);
  const runId = history ?? latest?.id;
  const query = useGetPlaybookRunQuery(runId ?? "", {
    skip: !runId, pollingInterval: active && latest?.id === runId ? 8000 : 0, skipPollingIfUnfocused: true,
    refetchOnMountOrArgChange: true,
  });
  const run = query.currentData?.playbookId === book.id ? query.currentData : null;
  // A link to an already open run should return to its result, even while inspecting an earlier step.
  const [inspection, setInspection] = useState<{ locationKey: string; id: string }>();
  const inspected = (inspection?.locationKey === locationKey && run?.attempts.find(item => item.id === inspection.id))
    || run?.attempts.at(-1);
  const inspect = (id: string) => setInspection(id === run?.attempts.at(-1)?.id ? undefined : { locationKey, id });
  const inspectStep = (id?: string) => {
    const attempt = run?.attempts.filter(item => item.stepId === id).at(-1);
    if (attempt) inspect(attempt.id);
  };
  const snapshot = history && run ? run.snapshot : null;
  const steps = snapshot?.steps ?? draft.steps;
  const selected = steps.find(step => step.id === selectedId);
  const expandButton = useRef<HTMLButtonElement>(null);
  const details = useModalViewTransition({ canOpen: !history });
  const expanded = details.modalProps.isOpen && !!selected;
  const previous = run?.snapshot.steps.find(step => step.kind !== "prompt" && step.nextId === selectedId);
  const currentResults = run && (history || !dirty && run.revision === saved.revision) ? run.attempts : [];
  const statuses = new Map(currentResults.map(item => [item.stepId, item.status]));
  const prior = currentResults.filter(item => item.stepId === previous?.id && item.status === "completed").at(-1);
  const sample = (previous?.kind === "entry" ? prior?.input : prior?.result)?.slice(0, 12000);
  const hasTrigger = draft.steps.some(step => step.kind === "entry" && (step.timing || step.webhook));
  const scheduled = saved.scheduledRevision != null;
  const unpublished = scheduled && (saved.hasUnpublishedChanges || (dirty && !samePlaybookAutomation(draft, saved)));
  const owner = useRef(getTransport());
  const alive = () => mounted.current && getTransport() === owner.current;
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const visit = (id?: string) => {
    details.dismiss();
    setError("");
    navigate(playbookHref(book.id, id), { replace: true });
  };
  const perform = async (action: (current: Playbook) => Promise<void> | void) => {
    if (lock.current || !alive()) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const current = await editor.flush();
      if (alive()) await action(current);
    } catch (cause) {
      if (alive()) setError(errorText(cause));
    } finally {
      lock.current = false;
      if (alive()) setBusy(false);
    }
  };
  useImperativeHandle(ref, () => ({ beforeLeave: action => void perform(action) }));
  const [schedule] = useSetPlaybookScheduleMutation();
  const [runNow] = useRunPlaybookMutation();
  const [create] = useCreatePlaybookMutation();
  const [removeBook] = useDeletePlaybookMutation();
  const back = () => perform(() => navigate(PLAYBOOKS_PATH));
  const createBook = (mode: "new" | "duplicate") => perform(async current => {
    const input = mode === "new" ? newPlaybook() : duplicatePlaybook(snapshot ?? current);
    const result = await create(input).unwrap();
    if (alive()) navigate(playbookHref(result.id));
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
  const editSteps = (next: PlaybookStep[]) => {
    if (history || busy) return;
    setError("");
    editor.change({ ...draft, steps: next });
  };
  const editStep = (item: PlaybookStep) => editSteps(steps.map(value => value.id === item.id ? item : value));
  const expand = (id: string, opener: HTMLButtonElement) => {
    expandButton.current = opener;
    select(id);
    details.expand();
  };
  const add = (kind: PlaybookStep["kind"]) => {
    try {
      const result = addStep(steps, kind, selected?.id);
      editSteps(result.steps);
      select(selected ? result.id : undefined);
    } catch (cause) { setError(errorText(cause)); }
  };
  const remove = (id: string) => {
    details.dismiss();
    editSteps(removeStep(steps, id));
    select(undefined);
  };

  const notice = error || editor.failure ? (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-s text-danger">
      <span className="min-w-0 flex-1 wrap-anywhere">{editor.failure || error}</span>
      {editor.failure ? <div className="flex w-full flex-wrap gap-1">
        <Button variant="ghost" onClick={() => void perform(() => {})}>Retry save</Button>
        <Button variant="ghost" onClick={() => {
          details.dismiss();
          editor.reload();
          setEditingName(null);
          setError("");
        }}>Discard local changes</Button>
      </div> : <Button variant="icon" aria-label="Dismiss error" onClick={() => setError("")}><Close /></Button>}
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

  return <div className="h-full text-primary-900 dark:text-primary-100">
    <PlaybookCanvas key={`canvas:${history ?? "draft"}`} steps={steps} statuses={statuses} mates={overview?.assistants ?? []}
      tab={tab} onTabChange={onTabChange}
      cardEditor={history ? undefined : { mates, onEdit: editStep, onSelect: select, onExpand: expand,
        published: scheduled && !unpublished, webhookEntryIds: saved.webhookEntryIds, liveWebhookEntryIds: saved.liveWebhookEntryIds }}
      stepExpanded={expanded} history={!!history} busy={busy} showGrid={showGrid} notice={expanded ? null : notice}
      selected={history ? inspected?.stepId : selected?.id}
      titleBar={<PlaybookTitle title={history ? snapshot?.title ?? book.title : editingName ?? draft.title}
        readOnly={!!history} busy={busy} active={active} onBack={back}
        showGrid={showGrid} onToggleGrid={() => onTabChange({ showGrid: !showGrid })}
        onNew={() => void createBook("new")} onRemove={() => setDeleting(true)}
        onDuplicate={history && (!snapshot || run?.source === "test") ? undefined : () => void createBook("duplicate")}
        onRename={title => {
          setEditingName(title);
          if (title != null) editor.change({ ...draft, title });
        }} />}
      actions={history ? <EditPlaybookButton onClick={() => visit()} /> :
        <PlaybookActions busy={busy} active={active} steps={steps} mates={mates} hasHistory={!!latest}
          scheduled={scheduled} canSchedule={hasTrigger && (!scheduled || unpublished)} hasLiveWebhook={saved.liveWebhookEntryIds.length > 0}
          needsReview={latest?.status === "waiting"}
          onHistory={() => latest && void perform(() => visit(latest.id))} onSchedule={setSchedule}
          onRun={entryId => void execute({ entryId })} />}
      onSelect={history ? inspectStep : select} onDismiss={() => history ? visit() : select(undefined)}
      onChange={editSteps} onAdd={add} onArrange={() => editSteps(arrange(steps))} onRemove={remove}>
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
      className={cn("w-full text-primary-900 dark:text-primary-100", selected.kind === "entry" ? "max-w-156" : "max-w-lg")}>
      <div inert={busy} className="flex min-h-0 flex-col">
        <StepSettings step={selected} steps={steps} mates={mates} sample={sample} busy={active || busy} saved={saved}
          onOpenRun={id => void perform(() => visit(id))}
          stepTest={tab?.stepTest} onTestChange={stepTest => onTabChange({ stepTest })}
          notice={error || editor.failure ? notice : null} onChange={editStep}
          onClose={() => details.collapse()} onRemove={() => remove(selected.id)} onTest={test => void execute({ test })} />
      </div>
    </Modal>}
    {deleting && <Modal isOpen onClose={() => setDeleting(false)} className="w-full max-w-sm" aria-describedby={removalDescriptionId}>
      <ModalHeader onClose={() => setDeleting(false)}>
        <Body as="h2" weight="medium">Remove playbook?</Body>
      </ModalHeader>
      <div className="space-y-5 px-6 pb-5">
        <Muted id={removalDescriptionId} size="s" className="wrap-anywhere">
          This removes <Body as="span" size="inherit" weight="medium">“{draft.title}”</Body>, its triggers and run history. Mate chats and Atlas pages will stay available.
        </Muted>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleting(false)}>Cancel</Button>
          <Button variant="danger" disabled={busy || active} onClick={() => { setDeleting(false); void deletePlaybook(); }}>Remove</Button>
        </div>
      </div>
    </Modal>}
  </div>;
}
