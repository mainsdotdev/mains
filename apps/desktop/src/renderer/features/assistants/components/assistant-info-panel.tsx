import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { isAssistantRobotShape, type Assistant, type AssistantConversation, type AssistantOverview, type AssistantProfile, type AssistantTeam } from "@mains/contracts/assistants";
import { Alert, Button, Input, Label, Select, SegmentedTabs, Textarea } from "@/components/ui";
import { Close, Download, Edit, Undo } from "@/components/ui/icons";
import { AgentMarkdown } from "@/components/agent-markdown";
import { useGetProviderModelsQuery } from "@/lib/redux/api";
import { useUpdateAssistantProfileMutation } from "@/lib/redux/api/assistantsApi";
import { formatEffortLevel } from "@/lib/format";
import { formatModelDisplayName, getModelPrettyName } from "@/lib/model-display";
import { getProviderVariantById, pickDefaultEffort } from "@/lib/provider-variants";
import { AssistantAvatar } from "./assistant-avatar";
import { AssistantAvatarPicker } from "./assistant-avatar-picker";
import { AssistantRobotPreview } from "./assistant-robot-avatar";
import { AssistantMemoryPanel } from "./assistant-memory";
import { AssistantAssignments } from "./assistant-assignments";
import { AssistantChatsPanel } from "./assistant-chats-panel";
import { AssistantPanelSection } from "./assistant-panel-section";
import { ASSISTANT_PROFILE_TRIGGER_ID, transitionAssistantDetails } from "./assistant-profile-header";
import { AssistantRoutines } from "./assistant-routines";
import { AssistantTools } from "./assistant-tools";
import { AssistantTeamEditor } from "./assistant-team-editor";
import { AssistantRuntimeFields, assistantRuntimeDraft, type AssistantRuntimeDraft } from "./assistant-runtime-fields";
import { errorText } from "../lib/assistant-ui";
import { ASSISTANT_INFO_TABS, type AssistantInfoTab } from "../lib/assistant-navigation";
import { downloadMatePackage, SHOW_MATE_PACKAGE_ACTIONS } from "../lib/mate-package-file";
import { isAvatarWorking, type AssistantAvatarState } from "../lib/assistant-avatar-activity";

type EditableProfile = AssistantProfile & Pick<Assistant, "teamId" | "model" | "effort"> & AssistantRuntimeDraft;

function DetailsAvatar({ assistant, avatarState, className }: {
  assistant: Assistant;
  avatarState: AssistantAvatarState;
  className: string;
}) {
  return <span className="inline-flex shrink-0" data-mate-profile-avatar="">
    {isAssistantRobotShape(assistant.avatar.shape)
      ? <AssistantRobotPreview shape={assistant.avatar.shape} state={avatarState} className={className} />
      : <AssistantAvatar avatar={assistant.avatar} working={isAvatarWorking(avatarState)} seed={assistant.id} className={className} />}
  </span>;
}

function CompactDetailsIdentity({ assistant, avatarState }: { assistant: Assistant; avatarState: AssistantAvatarState }) {
  return <div className="flex min-w-0 items-center justify-center gap-2 px-5">
    <DetailsAvatar assistant={assistant} avatarState={avatarState} className="size-8" />
    <span data-mate-profile-name="" className="truncate text-sm font-medium">{assistant.name}</span>
  </div>;
}

function AssistantProfileDetails({ assistant, overview, avatarState, archiving, error, onToggleArchive }: {
  assistant: Assistant;
  overview: AssistantOverview;
  avatarState: AssistantAvatarState;
  archiving: boolean;
  error: string;
  onToggleArchive(): Promise<void>;
}) {
  const [updateProfile, { isLoading }] = useUpdateAssistantProfileMutation();
  const [edit, setEdit] = useState<{ draft: EditableProfile; original: EditableProfile } | null>(null);
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [createdTeams, setCreatedTeams] = useState<AssistantTeam[]>([]);
  const [failure, setFailure] = useState("");
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const saving = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const archivePending = useRef(false);
  const canEdit = !assistant.isArchived && !overview.welcomes?.some(welcome =>
    welcome.assistantId === assistant.id && welcome.question?.profileSetup && !welcome.question.profileSetup.saved);
  const draft = edit?.draft;
  const provider = getProviderVariantById(assistant.providerId);
  const {
    currentData: models = [], isFetching: loadingModels, error: modelError, refetch: reloadModels,
  } = useGetProviderModelsQuery(assistant.providerId);
  const modelOptions = models.map(model => ({
    value: model.id,
    label: formatModelDisplayName(getModelPrettyName(model, provider?.variant) || model.id, provider?.variant),
  }));
  const savedModelLabel = modelOptions.find(option => option.value === assistant.model)?.label
    ?? formatModelDisplayName(assistant.model, provider?.variant);
  const selectedModel = models.find(model => model.id === draft?.model);
  const efforts = selectedModel?.supportedEffortLevels ?? [];
  const modelChanged = !!edit && (edit.draft.model !== edit.original.model || edit.draft.effort !== edit.original.effort);
  const canSaveModel = !modelChanged || !!selectedModel && (!draft?.effort || efforts.includes(draft.effort));
  const teamLabelId = useId();
  const instructionsInputId = useId();
  const teams = new Map([...createdTeams, ...overview.teams]
    .filter(team => team.accountId === assistant.accountId).map(team => [team.id, team.name]));
  const teamName = assistant.teamId === null ? "No team" : teams.get(assistant.teamId) ?? "Unavailable team";

  useLayoutEffect(() => {
    if (!edit && restoreFocus.current) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [edit]);

  function beginEdit() {
    const { name, description, instructions, avatar, teamId, model, effort } = assistant;
    const original = { name, description, instructions, avatar, teamId, model, effort, ...assistantRuntimeDraft(assistant) };
    setFailure("");
    setEdit({ original, draft: original });
  }
  function changeDraft(changes: Partial<EditableProfile>) {
    setEdit(current => current && { ...current, draft: { ...current.draft, ...changes } });
  }
  function selectModel(id: string) {
    const next = models.find(model => model.id === id);
    if (!draft || !next || id === draft.model) return;
    const levels = next.supportedEffortLevels;
    const preferred = draft.effort || (provider?.variant === "codex" && (levels?.length ?? 0) > 1 ? "medium" : "");
    changeDraft({ model: id, effort: preferred ? pickDefaultEffort(levels, preferred) : "" });
  }
  function onTeamCreated(team: AssistantTeam) {
    setCreatedTeams(current => [...current.filter(value => value.id !== team.id), team]);
    changeDraft({ teamId: team.id });
    setCreatingTeam(false);
  }
  function closeEditor() {
    restoreFocus.current = true;
    setEdit(null);
    setCreatingTeam(false);
    setFailure("");
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || !canEdit || !canSaveModel || archiving || creatingTeam || saving.current) return;
    const { name, description, instructions, avatar, teamId, model, effort, permissionMode, codexApprovalMode } = edit.draft;
    if (!name.trim() || !instructions.trim()) return;
    const { teamId: expectedTeamId, model: expectedModel, effort: expectedEffort, permissionMode: expectedMode,
      codexApprovalMode: expectedApprovalMode, ...expectedProfile } = edit.original;
    const permissionChanged = permissionMode !== expectedMode || codexApprovalMode !== expectedApprovalMode;
    saving.current = true;
    setFailure("");
    try {
      await updateProfile({ accountId: assistant.accountId, id: assistant.id, expectedProfile,
        profile: { name: name.trim(), description: description.trim(), instructions: instructions.trim(), avatar },
        ...(teamId !== expectedTeamId && { teamChange: { teamId, expectedTeamId } }),
        ...(modelChanged && { modelChange: { model, effort, expectedModel, expectedEffort } }),
        ...(permissionChanged && { permissionChange: { mode: permissionMode, expectedMode,
          ...(assistant.providerId === "codex" && { approvalMode: codexApprovalMode, expectedApprovalMode }),
        } }),
      }).unwrap();
      closeEditor();
    } catch (requestError) {
      setFailure(errorText(requestError));
    } finally {
      saving.current = false;
    }
  }

  async function confirmArchive() {
    if (archivePending.current || archiving || assistant.isArchived) return;
    archivePending.current = true;
    try {
      await onToggleArchive();
    } finally {
      archivePending.current = false;
      setConfirmingArchive(false);
    }
  }

  const detailRows = [
    { label: "Provider", value: provider?.label ?? assistant.providerId },
    {
      label: "Model", value: savedModelLabel,
      control: draft && <Select aria-label="Model" size="sm" searchable value={draft.model}
        placeholder={formatModelDisplayName(draft.model, provider?.variant)}
        options={modelOptions}
        disabled={isLoading || creatingTeam || !models.length} onChange={selectModel} />,
    },
    {
      label: "Effort", value: assistant.effort ? formatEffortLevel(assistant.effort) : "—",
      control: draft && <Select aria-label="Effort" size="sm" value={draft.effort}
        placeholder={draft.effort ? formatEffortLevel(draft.effort) : efforts.length ? "Select effort" : "—"}
        options={efforts.map(value => ({ value, label: formatEffortLevel(value) }))}
        disabled={isLoading || creatingTeam || !efforts.length} onChange={effort => changeDraft({ effort })} />,
    },
  ];

  const restoreAction = assistant.isArchived && !draft
    ? { label: "Restore mate", icon: Undo, isLoading: archiving, onClick: () => void onToggleArchive() }
    : undefined;

  return <AssistantPanelSection action={restoreAction}>
    <form aria-label={draft ? "Edit mate profile" : undefined} onSubmit={save} className="space-y-4">
      {draft ? <CompactDetailsIdentity assistant={assistant} avatarState={avatarState} /> : <div className="flex flex-col items-center gap-2 text-center">
        <DetailsAvatar assistant={assistant} avatarState={avatarState} className="size-24" />
        <h3 data-mate-profile-name="" className="max-w-full wrap-break-word text-base font-medium text-primary-950 dark:text-primary-50">{assistant.name}</h3>
        {assistant.description && <p className="max-w-full wrap-break-word text-sm leading-relaxed text-primary-700 dark:text-primary-300">{assistant.description}</p>}
      </div>}
      {draft && <fieldset disabled={isLoading} className="glass-card min-w-0 space-y-3.5 rounded-2xl p-3.5">
        <AssistantAvatarPicker avatar={draft.avatar} seed={assistant.id} compact onChange={avatar => changeDraft({ avatar })} />
        <label className="flex flex-col gap-1.5 text-sm">
          <span>Name</span>
          <Input value={draft.name} onChange={event => changeDraft({ name: event.target.value })} autoComplete="off" autoFocus required maxLength={100} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span>Description</span>
          <Textarea value={draft.description} onChange={event => changeDraft({ description: event.target.value })} rows={2} maxLength={1000} />
        </label>
      </fieldset>}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-primary-950 dark:text-primary-50">Member</h3>
        {draft ? <div className="rounded-2xl glass-card p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <Label id={teamLabelId} as="span" className="shrink-0" size="sm" tone="secondary">Team</Label>
            <div className="ml-auto flex min-w-0 flex-wrap items-stretch justify-end gap-2">
              <Button className="inline-flex shrink-0 whitespace-nowrap" type="button" variant="secondary"
                disabled={isLoading || creatingTeam} aria-expanded={creatingTeam} onClick={() => setCreatingTeam(true)}>New team</Button>
              <div className="min-w-0">
                <Select aria-labelledby={teamLabelId} value={draft.teamId ?? ""} disabled={isLoading || creatingTeam}
                  options={[{ value: "", label: "No team" }, ...Array.from(teams, ([value, label]) => ({ value, label }))]}
                  placeholder="Unavailable team" onChange={teamId => changeDraft({ teamId: teamId || null })} />
              </div>
            </div>
          </div>
          {creatingTeam && <AssistantTeamEditor inline accountId={assistant.accountId}
            onCancel={() => setCreatingTeam(false)} onCreated={onTeamCreated} />}
        </div> : <dl className="flex items-baseline justify-between gap-4 rounded-2xl glass-card p-3.5">
          <dt className="shrink-0 text-sm font-medium text-primary-600 dark:text-primary-300">Team</dt>
          <dd className="min-w-0 wrap-break-word text-right text-sm font-medium leading-6 text-primary-950 dark:text-primary-50">{teamName}</dd>
        </dl>}
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-primary-950 dark:text-primary-50">Runtime</h3>
        <div className="rounded-2xl glass-card px-3.5 text-sm">
          <dl>
            {detailRows.map(({ label, value, control }) => <div key={label}
              className="flex items-center justify-between gap-4 border-b border-primary-200/70 py-3.5 last:border-b-0 dark:border-primary-800/60">
              <dt className="shrink-0 font-medium text-primary-600 dark:text-primary-300">{label}</dt>
              <dd className={`min-w-0 max-w-[70%] break-words text-right font-medium leading-6 text-primary-950 dark:text-primary-50 ${control ? "w-52" : ""} ${label === "Effort" ? "capitalize" : ""}`}>{control || value}</dd>
            </div>)}
          </dl>
          {draft && (modelError ? <div className="flex items-center justify-between gap-2 pb-3.5 text-xs">
            <span role="status" className="text-primary-600 dark:text-primary-300">Couldn’t load models.</span>
            <Button type="button" variant="ghost" disabled={loadingModels || isLoading} onClick={() => void reloadModels()}>Retry</Button>
          </div> : !models.length && <p role="status" className="pb-3.5 text-xs text-primary-600 dark:text-primary-300">
            {loadingModels ? "Loading models…" : "No models available."}
          </p>)}
        </div>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-primary-950 dark:text-primary-50">
          {draft ? <label htmlFor={instructionsInputId}>Instructions</label> : "Instructions"}
        </h3>
        <div className="rounded-2xl glass-card p-3.5">
          {draft ? <Textarea id={instructionsInputId} className="block" value={draft.instructions}
            onChange={event => changeDraft({ instructions: event.target.value })} rows={6} maxLength={16000} required disabled={isLoading} />
            : <AgentMarkdown className="leading-6 [&_p]:my-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">{assistant.instructions}</AgentMarkdown>}
        </div>
      </div>
      <AssistantRuntimeFields assistant={assistant} draft={draft} disabled={isLoading} onChange={changeDraft} />
      {!!(failure || error) && <p role="alert" className="text-sm text-danger">{failure || error}</p>}
      {draft ? <div className="flex justify-end gap-2">
        <Button type="submit" variant="primary" className="inline-flex min-h-9" isLoading={isLoading}
          disabled={!canEdit || !canSaveModel || archiving || creatingTeam || !draft.name.trim() || !draft.instructions.trim()}>Save</Button>
        <Button variant="ghost" className="inline-flex min-h-9" disabled={isLoading} onClick={closeEditor}>Cancel</Button>
      </div> : !assistant.isArchived && <div className="flex flex-wrap items-center gap-2">
        <Button ref={archiveButton} variant="danger" className="min-h-9" isLoading={archiving} aria-haspopup="dialog"
          onClick={() => setConfirmingArchive(true)}>Archive mate</Button>
        {canEdit && <div className="ml-auto flex flex-wrap justify-end gap-2">
          {SHOW_MATE_PACKAGE_ACTIONS && <Button type="button" variant="secondary" disabled={archiving} onClick={() => {
            setFailure("");
            try { downloadMatePackage(assistant); }
            catch (error) { setFailure(errorText(error)); }
          }}><Download aria-hidden="true" className="size-4" />Export package</Button>}
          <Button ref={editButton} variant="primary" className="min-h-9" disabled={archiving} onClick={beginEdit}
            leftIcon={<Edit aria-hidden="true" className="size-3.5" />}>Edit</Button>
        </div>}
      </div>}
    </form>
    <Alert isOpen={confirmingArchive && (!assistant.isArchived || archiving)} title={`Archive ${assistant.name}?`}
      description="Archiving moves this mate to Archived and pauses its routines. You can restore it from the sidebar."
      primaryButtonText="Archive" secondaryButtonText="Cancel" primaryButtonVariant="danger" isPrimaryLoading={archiving}
      returnFocusRef={archiveButton} onPrimary={() => void confirmArchive()}
      onSecondary={() => { if (!archivePending.current) setConfirmingArchive(false); }} />
  </AssistantPanelSection>;
}

export function AssistantInfoPanel({ id = "assistant-info-panel", triggerId = ASSISTANT_PROFILE_TRIGGER_ID, assistant, overview, avatarState, chats, selectedRunId, chatsError, onSelectChat, onRetryChats, onRetiredChat, isOpen, tab, onTabChange, onClose, onToggleArchive, archiving, error, openAssistant }: {
  id?: string;
  triggerId?: string;
  assistant: Assistant;
  overview: AssistantOverview;
  avatarState: AssistantAvatarState;
  chats?: AssistantConversation[];
  selectedRunId: string | null;
  chatsError?: unknown;
  onSelectChat(runId: string): void;
  onRetryChats(): void;
  onRetiredChat(runId: string): void;
  isOpen: boolean;
  tab: AssistantInfoTab;
  onTabChange(tab: AssistantInfoTab): void;
  onClose(): void;
  onToggleArchive(): Promise<void>;
  archiving: boolean;
  error: string;
  openAssistant(id: string, runId?: string | null): void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (isOpen) closeRef.current?.focus({ preventScroll: true }); }, [isOpen]);
  if (!isOpen) return null;
  const close = () => transitionAssistantDetails(triggerId, onClose, { restoreFocus: true });
  const contentId = id + "-content";
  const tasks = overview.assignments.filter(task => task.accountId === assistant.accountId && task.toAssistantId === assistant.id);
  const welcomeRunId = overview.welcomes?.find(welcome => welcome.assistantId === assistant.id && welcome.state !== "started")?.runId;
  return <aside id={id} data-assistant-info-panel="" aria-label={`About ${assistant.name}`}
    onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(); } }}
    className="mx-auto flex h-full min-h-0 w-full max-w-210 flex-col overflow-hidden text-primary-900 dark:text-primary-100">
      <header className="relative flex min-h-16 shrink-0 items-center justify-center px-12 pt-3 pb-2">
        <h2 className="text-center text-base font-medium text-primary-950 dark:text-primary-50">Mate details</h2>
        <Button ref={closeRef} variant="icon" aria-label="Close mate panel" tooltip="Back to chat"
          className="absolute right-2.25" tooltipPosition="bottom-left" onClick={close}><Close className="size-4" /></Button>
      </header>
      <div className="shrink-0 px-4 pb-3">
        <SegmentedTabs aria-label="Mate information" variant="plain" className="flex-wrap justify-center" panelId={contentId} value={tab} onChange={onTabChange}
          indicatorClassName="not-dark:bg-none not-dark:bg-shell-selection" options={ASSISTANT_INFO_TABS} />
      </div>
      {tab !== "profile" && <CompactDetailsIdentity assistant={assistant} avatarState={avatarState} />}
      <div id={contentId} role="tabpanel" aria-label={ASSISTANT_INFO_TABS.find(option => option.value === tab)?.label}
        className="flex min-h-0 flex-1 flex-col">
        {tab === "routines" ? <AssistantRoutines assistant={assistant} onOpenChat={onSelectChat} />
          : tab === "tools" ? <AssistantTools assistant={assistant} editable={!assistant.isArchived && !archiving && !overview.welcomes?.some(welcome =>
            welcome.assistantId === assistant.id && welcome.question?.profileSetup && !welcome.question.profileSetup.saved)} />
          : tab === "chats" ? <AssistantChatsPanel chats={chats} selectedRunId={selectedRunId} error={chatsError}
            disabled={assistant.isArchived} welcomeRunId={welcomeRunId} assignments={overview.assignments}
            onSelect={onSelectChat} onRetry={onRetryChats} onRetired={onRetiredChat} />
          : tab === "memory" ? <AssistantMemoryPanel key={assistant.id} assistant={assistant} memories={overview.memories} />
          : tab === "tasks" ? <AssistantAssignments key={assistant.id} assistant={assistant} assignments={tasks} assistants={overview.assistants} openAssistant={openAssistant} />
          : <AssistantProfileDetails key={assistant.id} assistant={assistant} overview={overview} avatarState={avatarState}
            archiving={archiving} error={error} onToggleArchive={onToggleArchive} />}
      </div>
    </aside>;
}
