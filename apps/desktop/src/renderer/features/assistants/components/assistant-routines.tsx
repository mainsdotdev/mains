import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Assistant } from "@mains/contracts/assistants";
import { Alert, AsciiSpinner, Button, Caption, ErrorText, Input, Label, Muted, Select, Text, Textarea, Toggle } from "@/components/ui";
import { Branch, Clock, Edit, Trash } from "@/components/ui/icons";
import { useListProjectsQuery, useListWorkspaceGitStatesQuery, useListWorkspacesQuery } from "@/lib/redux/api";
import { useCreateAssistantRoutineMutation, useDeletePulseMutation, useGetPulsesQuery, useRunPulseNowMutation, useTogglePulseMutation, useUpdatePulseMutation, type Pulse, type PulseFrequency } from "@/lib/redux/api/pulseApi";
import { SchedulePicker } from "@/features/pulse/components/pulse-pickers";
import { PulseWebhookSettings, PulseWebhookSetup } from "@/features/pulse/components/pulse-webhook-settings";
import { PulseTriggerPicker } from "@/features/pulse/components/pulse-trigger-picker";
import { useCreatePulseWebhook } from "@/features/pulse/hooks/use-create-pulse-webhook";
import { formatSchedule } from "@/features/pulse/lib/format-schedule";
import { formatAbsoluteDate } from "@/lib/format-date";
import { getTransport, type Transport } from "@/lib/transport";
import { errorText } from "../lib/assistant-ui";
import { AssistantPanelEmptyState, AssistantPanelSection } from "./assistant-panel-section";

const WORK_LOCATION = { value: "", label: "Work (no workspace)" };
type RoutineChatRequest = {
  transport: Transport;
} & ({ phase: "queued"; assignmentId: string; previousRunId: string | null } | { phase: "ready"; runId: string });

export function AssistantRoutines({ assistant, onOpenChat }: { assistant: Assistant; onOpenChat(runId: string): void }) {
  const { currentData, error, refetch } = useGetPulsesQuery(undefined, { pollingInterval: 15_000, skipPollingIfUnfocused: true });
  const routines = currentData?.filter(pulse => pulse.accountId === assistant.accountId && pulse.assistantId === assistant.id);
  const [editing, setEditing] = useState<{ pulse: Pulse | null } | null>(null);
  const [deleting, setDeleting] = useState<Pulse | null>(null);
  const [failure, setFailure] = useState("");
  const [remove, removing] = useDeletePulseMutation();
  const editingPulse = editing?.pulse;
  const creating = editingPulse === null;
  const hasEditor = creating || routines?.some(pulse => pulse.id === editingPulse?.id);
  const closeEditor = () => setEditing(current => current === editing ? null : current);
  return <AssistantPanelSection label="Mate routines" action={!hasEditor ? {
    label: "New routine", disabled: assistant.isArchived, onClick: () => setEditing({ pulse: null }),
  } : undefined}>
    {creating && <RoutineForm assistant={assistant} pulse={null} onClose={closeEditor} onOpenChat={onOpenChat} />}
    {!!error && <ErrorText as="div" role="alert" className="flex flex-wrap items-center justify-between gap-2">{errorText(error)}<Button variant="ghost" onClick={() => void refetch()}>Retry</Button></ErrorText>}
    {failure && <ErrorText role="alert" className="wrap-anywhere">{failure}</ErrorText>}
    {!currentData && !error && <Muted as="div" role="status" className="flex items-center gap-2"><AsciiSpinner variant="inherit" />Loading routines…</Muted>}
    {routines?.length === 0 && !error && <AssistantPanelEmptyState>No routines yet. Add one here or in chat.</AssistantPanelEmptyState>}
    {routines?.map(pulse => <RoutineRow key={pulse.id} pulse={pulse} disabled={assistant.isArchived}
      editor={editingPulse?.id === pulse.id ? <RoutineForm assistant={assistant} pulse={editingPulse} onClose={closeEditor} onOpenChat={onOpenChat} /> : undefined}
      onEdit={() => setEditing({ pulse })} onDelete={() => { setFailure(""); setDeleting(pulse); }} onOpenChat={onOpenChat} />)}
    <Alert isOpen={!!deleting} title="Delete routine?" description="Future scheduled runs stop. Tasks already queued or running continue; their chats stay in history."
      primaryButtonText="Delete" secondaryButtonText="Cancel" primaryButtonVariant="danger" isPrimaryLoading={removing.isLoading}
      onPrimary={() => { if (deleting) void remove(deleting.id).unwrap().then(() => setDeleting(null)).catch(e => { setFailure(errorText(e)); setDeleting(null); }); }} onSecondary={() => setDeleting(null)} />
  </AssistantPanelSection>;
}

function RoutineForm({ assistant, pulse, onClose, onOpenChat }: { assistant: Assistant; pulse: Pulse | null; onClose(): void; onOpenChat(runId: string): void }) {
  const [title, setTitle] = useState(pulse?.title ?? "");
  const [prompt, setPrompt] = useState(pulse?.prompt ?? "");
  const [workspaceId, setWorkspaceId] = useState(pulse?.workspaceId ?? "");
  const [schedule, setSchedule] = useState({ frequency: pulse?.frequency ?? "daily" as PulseFrequency, hour: pulse?.hour ?? 9, minute: pulse?.minute ?? 0, dayOfWeek: pulse?.dayOfWeek ?? null });
  const [scheduleEnabled, setScheduleEnabled] = useState(pulse?.scheduleEnabled !== false);
  const timezone = pulse?.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [failure, setFailure] = useState("");
  const { currentData: workspaces } = useListWorkspacesQuery();
  const { currentData: projects } = useListProjectsQuery();
  const { currentData: gitStates } = useListWorkspaceGitStatesQuery();
  const branchByWorkspaceId = new Map(gitStates?.map(({ workspaceId, branch }) => [workspaceId, branch]));
  const options = (workspaces ?? []).filter(workspace => workspace.accountId === assistant.accountId && !workspace.isArchived && !workspace.isReplica).map(workspace => {
    const project = projects?.find(project => project.id === workspace.projectId && project.accountId === assistant.accountId);
    const branch = branchByWorkspaceId.get(workspace.id);
    if (!branch) {
      const label = project?.name && project.name !== workspace.name ? `${project.name} / ${workspace.name}` : workspace.name;
      return { value: workspace.id, label };
    }
    const name = project?.name || workspace.name;
    return {
      value: workspace.id,
      label: `${name} ${branch}`,
      labelContent: <span className="flex min-w-0 items-center gap-1.5">
        <Text as="span" size="inherit" tone="inherit" className="truncate">{name}</Text>{" "}
        <Branch aria-hidden="true" className="size-3.25 shrink-0 text-primary-500" />
        <Text as="span" size="inherit" tone="subtle" className="truncate">{branch}</Text>
      </span>,
    };
  });
  const selectedWorkspace = options.find(option => option.value === workspaceId);
  const [create, creating] = useCreateAssistantRoutineMutation();
  const [update, updating] = useUpdatePulseMutation();
  const input = { title: title.trim(), prompt: prompt.trim(), ...schedule, scheduleEnabled, timezone };
  const createRoutine = () => create({ accountId: assistant.accountId, assistantId: assistant.id, input: {
    ...input, mode: workspaceId ? "developer" : "work", workspaceId: workspaceId || null,
  } }).unwrap();
  const setup = useCreatePulseWebhook(createRoutine);
  const isWebhookCreation = !pulse && !scheduleEnabled;
  const busy = creating.isLoading || updating.isLoading || setup.busy;
  const valid = setup.sameBackend && !assistant.isArchived && !!title.trim() && !!prompt.trim() && (!workspaceId || !!pulse || options.some(option => option.value === workspaceId));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    setFailure("");
    try {
      if (isWebhookCreation) { await setup.addWebhook(); return; }
      if (pulse) await update({ id: pulse.id, input }).unwrap();
      else await createRoutine();
      onClose();
    } catch (e) { setFailure(errorText(e)); }
  }
  if (setup.saved) return <div className="glass-card rounded-2xl p-3.5">
    <PulseWebhookSetup webhook={setup.webhook} busy={setup.busy} error={setup.error}
      canRetry={setup.sameBackend && !assistant.isArchived} onRetry={() => void setup.addWebhook()} onClose={onClose} />
  </div>;

  const formError = isWebhookCreation || !setup.sameBackend ? setup.error : failure;
  const scheduleFields = scheduleEnabled && <div role="group" aria-label="Routine schedule" className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <fieldset disabled={busy} className="min-w-0"><SchedulePicker {...schedule} onChange={setSchedule} /></fieldset>
    <Caption>{timezone}</Caption>
  </div>;
  return <form aria-label={pulse ? "Edit routine" : "New routine"} onSubmit={event => void submit(event)} className="glass-card space-y-3.5 rounded-2xl p-3.5">
    <label className="flex flex-col gap-2"><Label as="span">Routine name</Label><Input required autoFocus maxLength={200} value={title} disabled={busy} onChange={event => setTitle(event.target.value)} placeholder="Morning release check" /></label>
    <label className="flex flex-col gap-2"><Label as="span">Task and completion criteria</Label><Textarea required maxLength={24000} value={prompt} disabled={busy} onChange={event => setPrompt(event.target.value)} className="min-h-28 rounded-2xl" placeholder="What should happen, and what should the mate report?" /></label>
    {pulse ? <section aria-label="Triggers" className="space-y-2">
      <Label as="span" className="block">Triggers</Label>
      <div className="rounded-xl bg-primary-50 px-3 py-1 dark:bg-primary-800/55">
        <Toggle label="Scheduled runs" size="sm" enabled={scheduleEnabled} disabled={busy} onChange={setScheduleEnabled} />
        {scheduleFields}
      </div>
      <PulseWebhookSettings pulseId={pulse.id} disabled={busy || assistant.isArchived} onOpenChat={onOpenChat} />
    </section> : <>
      <PulseTriggerPicker scheduleEnabled={scheduleEnabled} disabled={busy} onChange={setScheduleEnabled} />
      {scheduleFields}
    </>}
    <div className="flex flex-col gap-2">
      <Label id="routine-location-label" as="span">Run in</Label>
      {pulse ? <Text tone="secondary" className="rounded-xl bg-primary-100 px-3 py-2 dark:bg-primary-950">{pulse.mode === "developer" ? selectedWorkspace?.labelContent ?? selectedWorkspace?.label ?? "Workspace unavailable" : WORK_LOCATION.label}</Text>
        : <Select animationDirection="down" aria-labelledby="routine-location-label" value={workspaceId} disabled={busy} options={[WORK_LOCATION, ...options]} onChange={setWorkspaceId} />}
      <Muted size="xs" tone="subtle">Uses this mate’s model and memory.</Muted>
    </div>
    {formError && <ErrorText role="alert" className="wrap-anywhere">{formError}</ErrorText>}
    <div className="flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !valid} isLoading={busy}>{pulse ? "Save routine" : isWebhookCreation ? "Add webhook" : "Create routine"}</Button></div>
  </form>;
}

function RoutineRow({ pulse, disabled, editor, onEdit, onDelete, onOpenChat }: { pulse: Pulse; disabled: boolean; editor?: ReactNode; onEdit(): void; onDelete(): void; onOpenChat(runId: string): void }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [toggle, toggling] = useTogglePulseMutation();
  const [run, running] = useRunPulseNowMutation();
  const [failure, setFailure] = useState("");
  const [requestedChat, setRequestedChat] = useState<RoutineChatRequest | null>(null);
  const mounted = useRef(false);
  const openedChat = useRef<RoutineChatRequest | null>(null);
  const scheduled = pulse.scheduleEnabled !== false;
  const status = !pulse.isActive ? "Paused" : pulse.nextRunAt ? `Next: ${formatAbsoluteDate(pulse.nextRunAt)}` : null;
  const error = failure || pulse.lastError;

  // The queue assigns an ID before its chat exists. Only the matching
  // assignment in the live Pulse data can resolve a queued chat request.
  if (requestedChat?.phase === "queued" && pulse.lastAssignmentId === requestedChat.assignmentId) {
    if (pulse.lastRunId && pulse.lastRunId !== requestedChat.previousRunId) {
      setRequestedChat({ phase: "ready", runId: pulse.lastRunId, transport: requestedChat.transport });
    } else if (pulse.lastAssignmentStatus && ["failed", "canceled", "uncertain"].includes(pulse.lastAssignmentStatus)) {
      setRequestedChat(null);
      setFailure("The routine ended before its chat opened. Check Assignments for details.");
    }
  }

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (requestedChat?.phase !== "ready" || openedChat.current === requestedChat || getTransport() !== requestedChat.transport) return;
    openedChat.current = requestedChat;
    onOpenChat(requestedChat.runId);
  }, [requestedChat, onOpenChat]);

  function act(operation: Promise<unknown>) {
    setFailure("");
    void operation.catch(error => {
      setFailure(errorText(error));
      setExpanded(true);
    });
  }

  async function runNow() {
    const transport = getTransport();
    const current = () => mounted.current && getTransport() === transport;
    setFailure("");
    try {
      const result = await run(pulse.id).unwrap();
      if (!current()) return;
      if (!result?.lastAssignmentId) throw new Error("The routine could not be started.");
      setRequestedChat(result.lastRunId && result.lastRunId !== pulse.lastRunId
        ? { phase: "ready", runId: result.lastRunId, transport }
        : { phase: "queued", assignmentId: result.lastAssignmentId, previousRunId: pulse.lastRunId, transport });
    } catch (failure) {
      if (!current()) return;
      setFailure(errorText(failure));
      setExpanded(true);
    }
  }

  if (editor) return editor;
  const waitingForChat = requestedChat?.phase === "queued";

  return <article aria-labelledby={`${id}-title`} className="glass-card min-w-0 rounded-2xl text-primary-900 dark:text-primary-100">
    <div className="flex items-center hover:bg-primary-300/20 dark:hover:bg-primary/5 rounded-2xl">
      <Button variant="bare" aria-labelledby={`${id}-title`} aria-describedby={`${id}-schedule`}
        aria-expanded={expanded} aria-controls={`${id}-details`} onClick={() => setExpanded(open => !open)}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-3.5 py-2.5 text-left">
        <Clock aria-hidden="true" className="size-4 shrink-0 text-primary-500" />
        <span className="flex min-w-0 flex-col">
          <Text as="span" id={`${id}-title`} title={pulse.title} weight="medium" className="truncate leading-5">{pulse.title}</Text>
          <Caption id={`${id}-schedule`} tone="subtle" className="truncate leading-4">
            {scheduled ? formatSchedule(pulse) : "Schedule off"}{error && <ErrorText as="span" size="inherit"> · Error</ErrorText>}
          </Caption>
        </span>
      </Button>
      <Toggle aria-label={`${pulse.isActive ? "Pause" : "Resume"} ${pulse.title}`} size="sm" enabled={pulse.isActive}
        disabled={disabled || toggling.isLoading} onChange={isActive => act(toggle({ id: pulse.id, isActive }).unwrap())} className="shrink-0 py-0 pr-3.5" />
    </div>
    <div id={`${id}-details`} role="group" aria-label="Routine details" inert={!expanded} aria-hidden={!expanded || undefined}
      className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-250 ease-in-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
      <div className="min-h-0 overflow-hidden">
        <div className="mx-2.5 mt-1.5 mb-2.5 space-y-2.5 rounded-xl bg-primary-50 px-3 py-2.5 dark:bg-primary-800/55">
          <Text className="whitespace-pre-wrap wrap-anywhere leading-relaxed">{pulse.prompt}</Text>
          {(scheduled || status || pulse.lastAssignmentStatus) && <Muted as="div" size="xs" tone="subtle" className="flex flex-wrap gap-x-3 gap-y-0.5">
            {scheduled && <span>{pulse.timezone}</span>}
            {status && <span>{status}</span>}
            {pulse.lastAssignmentStatus && <span>Last task: {pulse.lastAssignmentStatus}</span>}
          </Muted>}
          {error && <ErrorText role="alert" size="xs" className="wrap-anywhere leading-relaxed">{error}</ErrorText>}
          {waitingForChat && <Muted role="status" size="xs" tone="subtle">Task queued. Its chat will open when it starts.</Muted>}
          <div className="flex flex-wrap items-center justify-end gap-1">
            {pulse.lastRunId && <Button variant="ghost" onClick={() => { setRequestedChat(null); onOpenChat(pulse.lastRunId!); }}>Open last chat</Button>}
            <Button variant="ghost" disabled={disabled || running.isLoading || waitingForChat} isLoading={running.isLoading} onClick={() => void runNow()}>Run now</Button>
            <Button variant="icon" aria-label={`Edit ${pulse.title}`} tooltip="Edit routine" disabled={disabled} onClick={onEdit}><Edit className="size-4" /></Button>
            <Button variant="icon" aria-label={`Delete ${pulse.title}`} tooltip="Delete routine" onClick={onDelete}><Trash className="size-4" /></Button>
          </div>
        </div>
      </div>
    </div>
  </article>;
}
