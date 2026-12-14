import { useMemo, useState } from "react";
import {
  Button,
  Input,
  Label,
  Textarea,
  Toggle,
  WizardModal,
  toast,
  useWizard,
  type WizardStep,
} from "@/components/ui";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import {
  useCreatePulseMutation,
  useGetRoutineScheduleSupportQuery,
  useUpdatePulseMutation,
  type Pulse,
} from "@/lib/redux/api/pulseApi";
import {
  applyTemplate,
  EMPTY_PULSE_FORM,
  formToCreateInput,
  getLocalTimezone,
  isPulseFormValid,
  pulseToForm,
  type PulseFormState,
} from "../hooks/use-pulse-form";
import {
  CollectionPicker,
  ModelPicker,
  ProviderPicker,
  PulseEffortPicker,
  ScheduleFields,
  SchedulePicker,
  WorkspacePicker,
} from "./pulse-pickers";
import type { PulseTemplate } from "../templates";
import type { ModeId } from "../../../../shared/modes";
import { useModeConfig } from "@/hooks/use-mode-config";
import { Calendar, Webhook } from "@/components/ui/icons";
import { Clock } from "@/components/ui/icons/space";
import { PulseWebhookSettings, PulseWebhookSetup } from "./pulse-webhook-settings";
import { PulseTriggerPicker } from "./pulse-trigger-picker";
import { useCreatePulseWebhook } from "../hooks/use-create-pulse-webhook";
import { appApi, getTransport } from "@/lib/transport";
import { cn } from "@/lib/cn";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useJumpToRun } from "@/features/workspace/hooks/use-jump-to-run";
import { formatScheduleDate, resolveCalendarSchedule, todayInTimezone } from "../lib/schedule-date";

type PulseWizardData = PulseFormState;

interface PulseModalProps {
  isOpen: boolean;
  onClose: () => void;
  pulse?: Pulse | null;
  initialTemplate?: PulseTemplate | null;
}

function buildInitialData(
  mode: ModeId,
  pulse?: Pulse | null,
  template?: PulseTemplate | null,
): PulseWizardData {
  // An existing pulse keeps the mode it was created with; a new one adopts
  // the active space's mode.
  if (pulse) return pulseToForm(pulse);
  const timezone = getLocalTimezone();
  const initial = {
    ...EMPTY_PULSE_FORM,
    mode,
    timezone,
    recurrence: { ...EMPTY_PULSE_FORM.recurrence, dateText: formatScheduleDate(todayInTimezone(timezone)) },
  };
  return template ? applyTemplate(initial, template) : initial;
}

// ─────────────────────────────────────────────────────────────
// Single-step body: title + prompt textarea + bottom toolbar + footer
// ─────────────────────────────────────────────────────────────

function PulseStep({ pulse, accountId, onOpenChat }: { pulse?: Pulse | null; accountId?: string; onOpenChat(runId: string): void }) {
  const ctx = useWizard<PulseWizardData>();
  const { data: draft, setData } = ctx;
  const pulseId = pulse?.id;
  const [createPulse] = useCreatePulseMutation();
  const [updatePulse] = useUpdatePulseMutation();
  const { currentData: scheduleSupport } = useGetRoutineScheduleSupportQuery();
  const [failure, setFailure] = useState("");
  const calendarEnabled = draft.scheduleEnabled && (scheduleSupport?.pulseCalendar || !!pulse?.schedule);
  // Weekday templates use the Monday–Friday selection when the backend supports it.
  const data: PulseFormState = calendarEnabled && !pulse && draft.frequency === "weekdays"
    ? { ...draft, frequency: "weekly", recurrence: { ...draft.recurrence, daysOfWeek: [1, 2, 3, 4, 5] } }
    : draft;
  const timezone = data.timezone || getLocalTimezone();
  const today = todayInTimezone(timezone);
  const savedDate = pulse?.schedule?.startDate;
  const calendar = calendarEnabled ? resolveCalendarSchedule(data.recurrence, data, today, savedDate) : undefined;
  const create = () => createPulse({ accountId: accountId!, input: formToCreateInput(data, calendar) }).unwrap();
  const setup = useCreatePulseWebhook(create);
  const isWebhookCreation = !pulseId && !data.scheduleEnabled;
  const canSubmit = !!accountId && isPulseFormValid(data) && setup.sameBackend && (calendar?.valid ?? true);

  function changeRecurrence(patch: Partial<PulseFormState["recurrence"]>, needsDate = false) {
    setData({
      frequency: data.frequency,
      recurrence: {
        ...data.recurrence,
        ...(needsDate && calendar?.startDate === "" && { dateText: formatScheduleDate(today) }),
        ...patch,
      },
    });
  }

  async function submit() {
    if ((!setup.saved && !canSubmit) || ctx.isSubmitting) return;
    if (calendar && !resolveCalendarSchedule(data.recurrence, data, todayInTimezone(timezone), savedDate).valid) {
      setFailure("Choose today or a later start date.");
      return;
    }
    ctx.setIsSubmitting(true);
    setFailure("");
    try {
      if (setup.saved || isWebhookCreation) {
        await setup.addWebhook();
        return;
      }
      if (pulseId) {
        const { mode: _mode, isActive: _active, frequency, dayOfWeek, hour, minute, timezone, schedule, ...input } = formToCreateInput(data, calendar);
        await updatePulse({
          id: pulseId,
          input: data.scheduleEnabled
            ? { ...input, frequency, dayOfWeek, hour, minute, timezone, ...(schedule !== undefined && { schedule }) }
            : input,
        }).unwrap();
      } else {
        await create();
      }
      toast.success(pulseId ? "Pulse updated" : "Pulse created");
      ctx.close();
    } catch (error) {
      setFailure(extractErrorMessage(error, "Could not save the Pulse."));
    } finally {
      ctx.setIsSubmitting(false);
    }
  }

  if (setup.saved) return <PulseWebhookSetup webhook={setup.webhook} busy={setup.busy} error={setup.error}
    canRetry={setup.sameBackend} onRetry={() => void submit()} onClose={ctx.close} />;

  const error = isWebhookCreation || !setup.sameBackend ? setup.error : failure;

  return (
    <div className={cn("-m-2", !pulseId && "flex min-h-108 flex-col not-dark:min-h-110")}>
      <div className={cn("mb-2", !pulseId && "flex flex-wrap items-center gap-x-3 gap-y-1.5")}>
        <Input
          variant="bare"
          type="text"
          value={data.title}
          disabled={ctx.isSubmitting}
          onChange={(e) => setData({ title: e.target.value })}
          placeholder="Automation title"
          aria-label="Automation title"
          className={cn(
            "bg-transparent not-dark:rounded-xl not-dark:bg-primary-200/60 not-dark:px-3 not-dark:py-2 not-dark:placeholder:text-primary-600",
            pulseId ? "w-full" : "min-h-8 max-w-full grow field-sizing-content",
          )}
        />
        {!pulseId && (
          <PulseTriggerPicker scheduleEnabled={data.scheduleEnabled} disabled={ctx.isSubmitting} onChange={(scheduleEnabled) => setData({ scheduleEnabled })} />
        )}
      </div>

      {/* Selection pills — developer pulses target a workspace, work/chat
          pulses an optional collection (sources travel with it). */}
      <fieldset disabled={ctx.isSubmitting} className="flex min-w-0 items-center -mx-2 flex-wrap mb-3">
        {data.mode === "developer" ? (
          <WorkspacePicker
            value={data.workspaceId}
            onChange={(id) => setData({ workspaceId: id })}
          />
        ) : (
          <CollectionPicker
            value={data.collectionId}
            onChange={(id) => setData({ collectionId: id })}
          />
        )}
        {data.scheduleEnabled && !calendarEnabled && <SchedulePicker
          frequency={data.frequency}
          hour={data.hour}
          minute={data.minute}
          dayOfWeek={data.dayOfWeek}
          onChange={(next) =>
            setData({
              frequency: next.frequency,
              hour: next.hour,
              minute: next.minute,
              dayOfWeek: next.dayOfWeek,
            })
          }
        />}
        <ProviderPicker
          value={data.providerId}
          mode={data.mode}
          onChange={(id) =>
            setData({
              providerId: id,
              model: "",
              thinkingMode: false,
              effortLevel: "",
            })
          }
        />
        <ModelPicker
          providerId={data.providerId}
          value={data.model}
          onChange={(id) =>
            setData({ model: id, thinkingMode: false, effortLevel: "" })
          }
        />
        <PulseEffortPicker
          providerId={data.providerId}
          modelId={data.model}
          thinkingMode={data.thinkingMode}
          effortLevel={data.effortLevel}
          onChange={(next) =>
            setData({
              thinkingMode: next.thinkingMode,
              effortLevel: next.effortLevel,
            })
          }
        />
      </fieldset>

      {!data.scheduleEnabled && pulse?.scheduleEnabled === false && pulse.hasWebhook === false && (
        <Button variant="secondary" className="mb-3" disabled={ctx.isSubmitting} onClick={() => setData({ scheduleEnabled: true })}>
          Enable schedule
        </Button>
      )}

      {calendar && <div role="group" aria-label="Schedule" className="mb-3 space-y-2">
        <Label as="span" size="s" tone="muted" weight="normal" className="flex items-center gap-1.5">
          <Calendar aria-hidden="true" className="size-3.5 shrink-0" />
          Schedule
        </Label>
        <ScheduleFields inline disabled={ctx.isSubmitting}
          frequency={data.frequency} hour={data.hour} minute={data.minute} dayOfWeek={data.dayOfWeek}
          onChange={next => setData({
            ...next,
            recurrence: {
              ...data.recurrence,
              ...(next.frequency === "monthly" && calendar.startDate === "" && { dateText: formatScheduleDate(today) }),
            },
          })}
          recurrence={{
            ...data.recurrence, timezone, savedDate, supportsMonthly: true,
            onDateTextChange: dateText => changeRecurrence({ dateText }),
            onInterval: interval => changeRecurrence({ interval }, Number(interval) > 1),
            onDaysOfWeek: daysOfWeek => changeRecurrence({ daysOfWeek }, daysOfWeek.length > 1),
          }} />
      </div>}

      {/* Prompt / description */}
      <Textarea
        variant="bare"
        value={data.prompt}
        disabled={ctx.isSubmitting}
        onChange={(e) => setData({ prompt: e.target.value })}
        placeholder="Add prompt e.g. look for crashes in $sentry"
        aria-label="Automation prompt"
        className={cn(
          "w-full resize-none bg-transparent py-4 text-sm placeholder-primary-400 dark:placeholder-primary-700 not-dark:rounded-xl not-dark:bg-primary-200/60 not-dark:px-3 not-dark:placeholder:text-primary-600",
          pulseId ? "h-36" : "min-h-36 flex-1",
        )}
      />
      {pulse?.hasWebhook && pulse.scheduleEnabled !== false && (
        <Toggle label="Scheduled runs" enabled={data.scheduleEnabled} disabled={ctx.isSubmitting} onChange={(scheduleEnabled) => setData({ scheduleEnabled })} />
      )}
      {pulse && (pulse.hasWebhook ?? pulse.scheduleEnabled === false) && (
        <PulseWebhookSettings pulseId={pulse.id} allowAdd={false} disabled={ctx.isSubmitting} onOpenChat={onOpenChat} />
      )}
      {error && <p role="alert" className="pb-1 text-sm text-danger">{error}</p>}

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 pt-3">
        <Button
          type="button"
          onClick={ctx.close}
          disabled={ctx.isSubmitting}
          variant="ghost"
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          onClick={() => void submit()}
          disabled={!canSubmit || ctx.isSubmitting}
          isLoading={ctx.isSubmitting}
        >
          {pulseId ? "Save" : isWebhookCreation ? "Add webhook" : "Create"}
        </Button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Modal
// ─────────────────────────────────────────────────────────────

export function PulseModal({
  isOpen,
  onClose,
  pulse,
  initialTemplate,
}: PulseModalProps) {
  const { data: account } = useGetAccountQuery();
  const { mode } = useModeConfig();
  const isEditing = !!pulse;
  const jumpToRun = useJumpToRun();

  // Remount the wizard when target identity changes so initialData is honored.
  const wizardKey = pulse?.id ?? initialTemplate?.id ?? "new";

  const initialData = useMemo(
    () => isOpen ? buildInitialData(mode, pulse, initialTemplate) : EMPTY_PULSE_FORM,
    [isOpen, mode, pulse, initialTemplate],
  );

  const steps: WizardStep<PulseWizardData>[] = useMemo(
    () => [
      {
        id: "pulse",
        title: isEditing ? "Edit automation" : "New pulse",
        titleIcon: ({ scheduleEnabled }) => {
          const isWebhook = pulse ? (pulse.hasWebhook ?? pulse.scheduleEnabled === false) : !scheduleEnabled;
          const Icon = isWebhook ? Webhook : Clock;
          return <Icon className="size-5.5! text-primary-900 dark:text-primary-100" />;
        },
        render: () => <PulseStep pulse={pulse} accountId={account?.id} onOpenChat={(runId) => {
          const transport = getTransport();
          void appApi.runs.getById(runId).then((result) => {
            if (getTransport() !== transport) return;
            if (!result.success || !result.data) { toast.error("The webhook chat is unavailable."); return; }
            onClose();
            return jumpToRun(result.data);
          }).catch(() => toast.error("Could not open the webhook chat."));
        }} />,
      },
    ],
    [isEditing, pulse, account?.id, jumpToRun, onClose],
  );

  return (
    <WizardModal<PulseWizardData>
      key={wizardKey}
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      steps={steps}
      initialData={initialData}
      className="max-w-4xl"
    />
  );
}
