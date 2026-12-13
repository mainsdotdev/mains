import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Assistant } from "@mains/contracts/assistants";
import { Alert, AsciiSpinner, Button, Caption, ErrorText, Input, Label, Muted, Select, Text, Textarea, Toggle } from "@/components/ui";
import { Clock, Edit, Trash, Webhook } from "@/components/ui/icons";
import { useCreateAssistantRoutineMutation, useDeletePulseMutation, useGetPulsesQuery, useGetRoutineScheduleSupportQuery, useRunPulseNowMutation, useTogglePulseMutation, useUpdatePulseMutation, type Pulse } from "@/lib/redux/api/pulseApi";
import { ScheduleFields } from "@/features/pulse/components/pulse-pickers";
import { PulseWebhookSettings, PulseWebhookSetup } from "@/features/pulse/components/pulse-webhook-settings";
import { PulseTriggerPicker } from "@/features/pulse/components/pulse-trigger-picker";
import { useCreatePulseWebhook } from "@/features/pulse/hooks/use-create-pulse-webhook";
import { formatSchedule } from "@/features/pulse/lib/format-schedule";
import { formatScheduleDate, isAllowedScheduleDate, parseScheduleDate, todayInTimezone } from "@/features/pulse/lib/schedule-date";
import { formatAbsoluteDate } from "@/lib/format-date";
import { getTransport, type Transport } from "@/lib/transport";
import { errorText } from "../lib/assistant-ui";
import { AssistantPanelEmptyState, AssistantPanelSection } from "./assistant-panel-section";
import { useRoutineWorkspaces, WORK_LOCATION } from "./routine-workspaces";

type RoutineChatRequest = {
  transport: Transport;
} & ({ phase: "queued"; assignmentId: string; previousRunId: string | null } | { phase: "ready"; runId: string });

type ScheduleTime = Pick<Pulse, "frequency" | "hour" | "minute" | "dayOfWeek">;
const DEFAULT_SCHEDULE: ScheduleTime = { frequency: "daily", hour: 9, minute: 0, dayOfWeek: null };

export function AssistantRoutines({ assistant, onOpenChat }: { assistant: Assistant; onOpenChat(runId: string): void }) {
  const { currentData: scheduleSupport } = useGetRoutineScheduleSupportQuery();
  const supportsSchedule = scheduleSupport?.calendar ?? false;
  const supportsMonthly = scheduleSupport?.monthly ?? false;
  const { currentData, error, refetch } = useGetPulsesQuery(undefined, { pollingInterval: 15_000, skipPollingIfUnfocused: true });
  const routines = currentData?.filter(pulse => pulse.accountId === assistant.accountId && pulse.assistantId === assistant.id);
  const [editing, setEditing] = useState<{ pulse: Pulse | null } | null>(null);
  const [deleting, setDeleting] = useState<Pulse | null>(null);
  const [failure, setFailure] = useState("");
  const [remove, removing] = useDeletePulseMutation();
  const editingPulse = editing?.pulse;
  const creating = editingPulse === null;
  const hasEditor = creating || routines?.some(pulse => pulse.id === editingPulse?.id);
  const closeEditor = () => {
    setEditing(current => current === editing ? null : current);
    void refetch();
  };
  return <AssistantPanelSection label="Mate routines" heading="Saved routines" action={{
    label: "New routine", disabled: assistant.isArchived || hasEditor, onClick: () => setEditing({ pulse: null }),
  }}>
    {creating && <RoutineForm assistant={assistant} supportsSchedule={supportsSchedule} supportsMonthly={supportsMonthly}
      pulse={null} onClose={closeEditor} onOpenChat={onOpenChat} />}
    {!!error && <ErrorText as="div" role="alert" className="flex flex-wrap items-center justify-between gap-2">{errorText(error)}<Button variant="ghost" onClick={() => void refetch()}>Retry</Button></ErrorText>}
    {failure && <ErrorText role="alert" className="wrap-anywhere">{failure}</ErrorText>}
    {!currentData && !error && <Muted as="div" role="status" className="flex items-center gap-2"><AsciiSpinner variant="inherit" />Loading routines…</Muted>}
    {routines?.length === 0 && !error && !creating && <AssistantPanelEmptyState>No routines yet. Add one here or in chat.</AssistantPanelEmptyState>}
    {!!routines?.length && <div className="space-y-3" hidden={creating}>
      {routines.map(pulse => <RoutineRow key={pulse.id} pulse={pulse} disabled={assistant.isArchived}
        editor={editingPulse?.id === pulse.id ? <RoutineForm assistant={assistant} supportsSchedule={supportsSchedule} supportsMonthly={supportsMonthly}
          pulse={editingPulse} onClose={closeEditor} onOpenChat={onOpenChat} /> : undefined}
        onEdit={() => setEditing({ pulse })} onDelete={() => { setFailure(""); setDeleting(pulse); }} onOpenChat={onOpenChat} />)}
    </div>}
    <Alert isOpen={!!deleting} title="Delete routine?" description="Scheduled runs and webhook triggers stop. Tasks already queued or running continue and their chats stay in history."
      primaryButtonText="Delete" secondaryButtonText="Cancel" primaryButtonVariant="danger" isPrimaryLoading={removing.isLoading}
      onPrimary={() => { if (deleting) void remove(deleting.id).unwrap().then(() => setDeleting(null)).catch(e => { setFailure(errorText(e)); setDeleting(null); }); }} onSecondary={() => setDeleting(null)} />
  </AssistantPanelSection>;
}

function RoutineForm({ assistant, pulse, supportsSchedule, supportsMonthly, onClose, onOpenChat }: {
  assistant: Assistant; pulse: Pulse | null; supportsSchedule: boolean; supportsMonthly: boolean;
  onClose(): void; onOpenChat(runId: string): void;
}) {
  const timezone = pulse?.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const savedTime: ScheduleTime = pulse
    ? { frequency: pulse.frequency, hour: pulse.hour, minute: pulse.minute, dayOfWeek: pulse.dayOfWeek }
    : DEFAULT_SCHEDULE;
  const [title, setTitle] = useState(pulse?.title ?? "");
  const [prompt, setPrompt] = useState(pulse?.prompt ?? "");
  const [workspaceId, setWorkspaceId] = useState(pulse?.workspaceId ?? "");
  const [time, setTime] = useState(savedTime);
  const today = todayInTimezone(timezone);
  const savedDate = pulse?.schedule?.startDate;
  const [dateText, setDateText] = useState(() => formatScheduleDate(pulse ? savedDate ?? "" : today));
  const [repeat, setRepeat] = useState(String(pulse?.schedule?.interval ?? 1));
  const [weeklyDays, setWeeklyDays] = useState(() => pulse?.schedule?.daysOfWeek.length
    ? pulse.schedule.daysOfWeek : [pulse?.dayOfWeek ?? 1]);
  const [scheduleEnabled, setScheduleEnabled] = useState(pulse?.scheduleEnabled !== false);
  const [webhookConfigured, setWebhookConfigured] = useState<boolean | null>(null);
  const canEditSchedule = !pulse || webhookConfigured === false;
  const [failure, setFailure] = useState("");
  const options = useRoutineWorkspaces(assistant.accountId);
  const selectedWorkspace = options.find(option => option.value === workspaceId);
  const [create, creating] = useCreateAssistantRoutineMutation();
  const [update, updating] = useUpdatePulseMutation();
  const calendar = canEditSchedule && (supportsSchedule || !!pulse?.schedule) && scheduleEnabled;
  const startDate = parseScheduleDate(dateText);
  const interval = Number(repeat);
  const daysOfWeek = time.frequency === "weekly" ? weeklyDays : [];
  // Keep the original day for clients that still display a single weekly day.
  const primaryDay = daysOfWeek.includes(time.dayOfWeek ?? -1) ? time.dayOfWeek : daysOfWeek[0] ?? null;
  const rule = startDate ? { startDate, interval, daysOfWeek } : null;
  const validSchedule = !calendar || (isAllowedScheduleDate(startDate, today, savedDate) && Number.isSafeInteger(interval) && interval >= 1 &&
    (!!startDate || time.frequency !== "monthly" && interval === 1 && daysOfWeek.length <= 1) &&
    (time.frequency !== "weekly" || daysOfWeek.length > 0));
  const details = { title: title.trim(), prompt: prompt.trim() };
  const input = {
    ...details, scheduleEnabled, timezone,
    ...(scheduleEnabled ? time : savedTime),
    ...(calendar && { dayOfWeek: primaryDay }),
    ...(calendar && (rule || pulse?.schedule) && { schedule: rule }),
  };
  const createRoutine = () => create({ accountId: assistant.accountId, assistantId: assistant.id, input: {
    ...input, mode: workspaceId ? "developer" : "work", workspaceId: workspaceId || null,
  } }).unwrap();
  const setup = useCreatePulseWebhook(createRoutine);
  const isWebhookCreation = !pulse && !scheduleEnabled;
  const busy = creating.isLoading || updating.isLoading || setup.busy;
  const valid = setup.sameBackend && !assistant.isArchived && !!title.trim() && !!prompt.trim() &&
    validSchedule && (!workspaceId || !!pulse || options.some(option => option.value === workspaceId));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    if (calendar && !isAllowedScheduleDate(startDate, todayInTimezone(timezone), savedDate)) {
      setFailure("Choose today or a later date.");
      return;
    }
    setFailure("");
    try {
      if (isWebhookCreation) { await setup.addWebhook(); return; }
      if (pulse) await update({ id: pulse.id, input: canEditSchedule ? input : details }).unwrap();
      else await createRoutine();
      onClose();
    } catch (e) { setFailure(errorText(e)); }
  }
  if (setup.saved) return <div className="glass-card rounded-2xl p-3.5">
    <PulseWebhookSetup webhook={setup.webhook} busy={setup.busy} error={setup.error}
      canRetry={setup.sameBackend && !assistant.isArchived} onRetry={() => void setup.addWebhook()} onClose={onClose} />
  </div>;

  const formError = isWebhookCreation || !setup.sameBackend ? setup.error : failure;
  const scheduleFields = scheduleEnabled && <div role="group" aria-label="Routine schedule" className="space-y-2">
    {!pulse && <Label as="span" className="block">Schedule</Label>}
    <ScheduleFields inline {...time} disabled={busy} keepWeekdays={pulse?.frequency === "weekdays"}
      onChange={next => {
        setTime(next);
        if (next.frequency === "monthly" && startDate === "") setDateText(formatScheduleDate(today));
      }}
      recurrence={calendar ? {
        dateText, timezone, savedDate, supportsMonthly: supportsMonthly || pulse?.frequency === "monthly",
        interval: repeat, daysOfWeek, onDateTextChange: setDateText,
        onInterval: value => {
          setRepeat(value);
          if (startDate === "" && Number(value) > 1) setDateText(formatScheduleDate(today));
        },
        onDaysOfWeek: days => {
          setWeeklyDays(days);
          if (startDate === "" && days.length > 1) setDateText(formatScheduleDate(today));
        },
      } : undefined} />
  </div>;
  const form = <form aria-label={pulse ? "Edit routine" : "New routine"} onSubmit={event => void submit(event)} className="glass-card space-y-3.5 rounded-2xl p-3.5">
    <label className="flex flex-col gap-2"><Label as="span">Routine name</Label><Input required autoFocus maxLength={200} value={title} disabled={busy} onChange={event => setTitle(event.target.value)} placeholder="Morning release check" /></label>
    <label className="flex flex-col gap-2"><Label as="span">Task and completion criteria</Label><Textarea required maxLength={24000} value={prompt} disabled={busy} onChange={event => setPrompt(event.target.value)} className="min-h-28 rounded-2xl" placeholder="What should happen, and what should the mate report?" /></label>
    {pulse ? <section aria-label="Triggers" className="space-y-2">
      <Label as="span" className="block">Triggers</Label>
      {canEditSchedule && <div className="rounded-xl bg-primary-50 px-3 py-1 dark:bg-primary-800/55">
        <Toggle label="Scheduled runs" enabled={scheduleEnabled} disabled={busy} onChange={setScheduleEnabled} />
        {scheduleFields}
      </div>}
      <PulseWebhookSettings pulseId={pulse.id} disabled={busy || assistant.isArchived} onOpenChat={onOpenChat}
        onWebhookPresenceChange={setWebhookConfigured} />
    </section> : scheduleFields}
    <div className="flex flex-col gap-2">
      <Label id="routine-location-label" as="span">Run in</Label>
      {pulse ? <Text tone="secondary" className="rounded-xl bg-primary-100 px-3 py-2 dark:bg-primary-950">{pulse.mode === "developer" ? selectedWorkspace?.labelContent ?? selectedWorkspace?.label ?? "Workspace unavailable" : WORK_LOCATION.label}</Text>
        : <Select animationDirection="down" aria-labelledby="routine-location-label" value={workspaceId} disabled={busy} options={[WORK_LOCATION, ...options]} onChange={setWorkspaceId} />}
    </div>
    {formError && <ErrorText role="alert" className="wrap-anywhere">{formError}</ErrorText>}
    <div className="flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !valid} isLoading={busy}>{pulse ? "Save routine" : isWebhookCreation ? "Add webhook" : "Create routine"}</Button></div>
  </form>;
  return pulse ? form : <div className="space-y-3.5">
    <PulseTriggerPicker scheduleEnabled={scheduleEnabled} disabled={busy} className="w-fit"
      onChange={enabled => { setFailure(""); setScheduleEnabled(enabled); }} />
    {form}
  </div>;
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
  const Icon = pulse.hasWebhook ? Webhook : Clock;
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
    <div className="flex items-center rounded-2xl">
      <Button variant="bare" aria-labelledby={`${id}-title`} aria-describedby={`${id}-schedule`}
        aria-expanded={expanded} aria-controls={`${id}-details`} onClick={() => setExpanded(open => !open)}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-3.5 py-2.5 text-left">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-primary-500" />
        <span className="flex min-w-0 flex-col">
          <Text as="span" id={`${id}-title`} title={pulse.title} weight="medium" className="truncate leading-5">{pulse.title}</Text>
          <Caption id={`${id}-schedule`} tone="subtle" className="truncate leading-4">
            {scheduled ? formatSchedule(pulse) : "Schedule off"}{error && <ErrorText as="span" size="inherit"> · Error</ErrorText>}
          </Caption>
        </span>
      </Button>
      <Toggle aria-label={`${pulse.isActive ? "Pause" : "Resume"} ${pulse.title}`} enabled={pulse.isActive}
        disabled={disabled || toggling.isLoading} onChange={isActive => act(toggle({ id: pulse.id, isActive }).unwrap())} className="shrink-0 py-0 pr-3.5" />
    </div>
    <div id={`${id}-details`} role="group" aria-label="Routine details" inert={!expanded} aria-hidden={!expanded || undefined}
      className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-250 ease-in-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
      <div className="min-h-0 overflow-hidden">
        <div className="mx-2.5 mt-1.5 mb-2.5 space-y-2.5 rounded-xl bg-primary-50 px-3 py-2.5 dark:bg-primary-800/55">
          <Text className="whitespace-pre-wrap wrap-anywhere leading-relaxed">{pulse.prompt}</Text>
          {status && <Muted as="div" size="xs" tone="subtle">{status}</Muted>}
          {error && <ErrorText role="alert" size="xs" className="wrap-anywhere leading-relaxed">{error}</ErrorText>}
          {waitingForChat && <Muted role="status" size="xs" tone="subtle">Task queued. Its chat will open when it starts.</Muted>}
          <div className="flex flex-wrap items-center justify-end gap-1">
            {pulse.lastRunId && <Button variant="ghost" onClick={() => { setRequestedChat(null); onOpenChat(pulse.lastRunId!); }}>Open last chat</Button>}
            <Button variant="secondary" className="not-dark:bg-primary-200/55" disabled={disabled || running.isLoading || waitingForChat} isLoading={running.isLoading} onClick={() => void runNow()}>Run now</Button>
            <Button variant="icon" aria-label={`Edit ${pulse.title}`} tooltip="Edit routine" disabled={disabled} onClick={onEdit}><Edit className="size-4" /></Button>
            <Button variant="icon" aria-label={`Delete ${pulse.title}`} tooltip="Delete routine" onClick={onDelete}><Trash className="size-4" /></Button>
          </div>
        </div>
      </div>
    </div>
  </article>;
}
