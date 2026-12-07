import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import type {
  Assistant,
  AssistantAvatar as Avatar,
  AssistantRobotShape,
  AssistantTeam,
} from "@mains/contracts/assistants";
import type { MatePackage } from "@mains/contracts/mate-packages";
import { assistantIntegrationName, assistantIntegrationProvider } from "@mains/contracts/assistants";
import {
  useGetSpacesQuery,
  useGetProviderModelsQuery,
  useGetProvidersQuery,
} from "@/lib/redux/api";
import {
  useAssistantOverviewQuery,
  useCreateAssistantMutation,
  useImportAssistantPackageMutation,
} from "@/lib/redux/api/assistantsApi";
import {
  Button,
  Input,
  Label,
  Select,
  SegmentedTabs,
  Textarea,
  WizardModal,
  type WizardContextValue,
  type WizardStep,
} from "@/components/ui";
import { Import } from "@/components/ui/icons";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { formatEffortLevel } from "@/lib/format";
import { dedupeModelsByPrettyName, formatModelDisplayName, getModelPrettyName } from "@/lib/model-display";
import { getModelIcon } from "@/lib/model-icons";
import { AssistantAvatar } from "./assistant-avatar";
import { ASSISTANT_AVATAR_PREVIEW_SIZE, AssistantAvatarPicker } from "./assistant-avatar-picker";
import { AssistantCreationTools, type AssistantCreationAccess } from "./assistant-creation-tools";
import { AssistantTeamEditor } from "./assistant-team-editor";
import { EMPTY_ASSISTANT_TOOLS } from "./assistant-tools";
import { DEFAULT_ROBOT_AVATAR, type RobotStyle } from "../lib/assistant-robot-presets";
import { errorText } from "../lib/assistant-ui";
import { readMatePackageFile, SHOW_MATE_PACKAGE_ACTIONS } from "../lib/mate-package-file";

const MATE_PROVIDER_OPTIONS = [
  { value: "claude_code", label: "Claude" },
  { value: "codex", label: "Codex" },
] as const;

const EMPTY_ACCESS: AssistantCreationAccess = { skills: [], tools: EMPTY_ASSISTANT_TOOLS };

function animateIdentityPart(element: Element, origin: DOMRect) {
  const target = element.getBoundingClientRect();
  if (!origin.width || !origin.height || !target.width || !target.height) return;
  const x = origin.x - target.x + (origin.width - target.width) / 2;
  const y = origin.y - target.y + (origin.height - target.height) / 2;
  return element.animate([
    { transform: `translate(${x}px, ${y}px)` },
    { transform: "none" },
  ], { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
}

export function AssistantProfileForm({
  accountId,
  onCreated,
  onClose,
  onManagePlugins,
}: {
  accountId: string;
  onCreated(id: string, teamId: string | null): void;
  onClose(): void;
  onManagePlugins?(providerId: string): void;
}) {
  const { data: spaces = [], isLoading: loadingSpaces } = useGetSpacesQuery();
  const { data: providers, isLoading: loadingProviders } =
    useGetProvidersQuery();
  const [providerChoice, setProviderChoice] =
    useState<(typeof MATE_PROVIDER_OPTIONS)[number]["value"]>();
  const accountSpaces = spaces.filter(
    (s) => s.accountId === accountId && !s.isArchived,
  );
  const hasProvider = (id: string) =>
    accountSpaces.some((s) => s.providerId === id) &&
    (!providers ||
      providers.some((provider) => provider.id === id && provider.isEnabled));
  const providerId =
    providerChoice ??
    (!hasProvider("codex") && hasProvider("claude_code")
      ? "claude_code"
      : "codex");
  const variant = providerId === "codex" ? "codex" : "claude";
  const availableProvider = hasProvider(providerId);
  const available = accountSpaces.filter((s) => s.providerId === providerId);
  const space =
    available.find(
      (s) => s.id === (providerId === "claude_code" ? "claude" : providerId),
    ) ?? available[0];
  const [accessDraft, setAccessDraft] = useState<{
    spaceId: string;
    providerId: string;
    selection: AssistantCreationAccess;
  }>();
  const access = accessDraft?.spaceId === space?.id && accessDraft?.providerId === providerId ? accessDraft.selection : EMPTY_ACCESS;
  const {
    currentData: models = [],
    isFetching,
    error: catalogError,
  } = useGetProviderModelsQuery(providerId, {
    skip: loadingProviders || !availableProvider,
  });
  const [modelId, setModelId] = useState("");
  const model = models.find((m) => m.id === modelId) ?? models[0];
  const efforts = model?.supportedEffortLevels ?? [];
  const [effortChoice, setEffortChoice] = useState("medium");
  const effort = efforts.includes(effortChoice) ? effortChoice : (efforts[0] ?? "");
  const [avatar, setAvatar] = useState<Avatar>(DEFAULT_ROBOT_AVATAR);
  const variantHistory = useRef<Partial<Record<RobotStyle, AssistantRobotShape>>>({});
  const [name, setName] = useState("");
  const trimmedName = name.trim();
  const reducedMotion = usePrefersReducedMotion();
  const avatarPreviewRef = useRef<HTMLDivElement>(null);
  const nameFieldRef = useRef<HTMLInputElement>(null);
  const identityOrigin = useRef<{ avatar: DOMRect; name: DOMRect } | null>(null);
  const attachIdentity = useCallback((heading: HTMLSpanElement | null) => {
    const origin = identityOrigin.current;
    if (!heading || !origin) return;
    if (reducedMotion) {
      identityOrigin.current = null;
      return;
    }
    const [avatar, name] = heading.children;
    if (!avatar?.animate || !name?.animate) return;
    const avatarMotion = animateIdentityPart(avatar, origin.avatar);
    const nameMotion = animateIdentityPart(name, origin.name);
    return () => { avatarMotion?.cancel(); nameMotion?.cancel(); };
  }, [reducedMotion]);
  const [failure, setFailure] = useState("");
  const [create, creation] = useCreateAssistantMutation();
  const [importPackage, importing] = useImportAssistantPackageMutation();
  const [packageDraft, setPackageDraft] = useState<{ value: MatePackage; filename: string; requestId: string }>();
  const [packageFailure, setPackageFailure] = useState("");
  const [readingPackage, setReadingPackage] = useState(false);
  const packageInput = useRef<HTMLInputElement>(null);
  const packageReadPending = useRef(false);
  const submitting = creation.isLoading || importing.isLoading;
  const {
    currentData: overview,
    isFetching: fetchingTeams,
    error: teamsError,
    refetch: refetchTeams,
  } = useAssistantOverviewQuery(accountId);
  const [createdTeams, setCreatedTeams] = useState<AssistantTeam[]>([]);
  const [teamChoice, setTeamChoice] = useState("");
  const [teamEditorOpen, setTeamEditorOpen] = useState(false);
  const teamLabelId = useId();
  const teams = [
    ...new Map(
      [...(overview?.teams ?? []), ...createdTeams]
        .filter((team) => team.accountId === accountId)
        .map((team) => [team.id, team]),
    ).values(),
  ];
  const loadingTeams = !!fetchingTeams && !overview;
  const missingTeam =
    !!teamChoice && !teams.some((team) => team.id === teamChoice);
  const teamOptions = [
    { value: "", label: "No team" },
    ...teams.map((team) => ({ value: team.id, label: team.name })),
  ];
  const sending = useRef(false);
  const mounted = useRef(true);
  const runtime = space && model && !isFetching && !loadingProviders && availableProvider && !teamEditorOpen && !missingTeam
    ? { teamId: teamChoice || null, spaceId: space.id, model: model.id, effort }
    : undefined;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const modelOptions = dedupeModelsByPrettyName(models, variant).map(candidate => {
    const label = formatModelDisplayName(getModelPrettyName(candidate, variant) || candidate.id, variant);
    return { value: candidate.id, label, icon: getModelIcon(label, variant) };
  });
  function onTeamCreated(team: AssistantTeam) {
    setCreatedTeams((current) => [
      ...current.filter((value) => value.id !== team.id),
      team,
    ]);
    setTeamChoice(team.id);
    setTeamEditorOpen(false);
  }
  async function openPackage(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || packageReadPending.current || sending.current) return;
    packageReadPending.current = true;
    setReadingPackage(true);
    setPackageFailure("");
    try {
      const value = await readMatePackageFile(file);
      if (!mounted.current) return;
      setPackageDraft({ value, filename: file.name, requestId: crypto.randomUUID() });
      setName(value.profile.name);
      setAvatar(value.profile.avatar);
      setAccessDraft(undefined);
      setFailure("");
    } catch (error) {
      if (mounted.current) setPackageFailure(errorText(error));
    } finally {
      packageReadPending.current = false;
      if (mounted.current) setReadingPackage(false);
    }
  }
  async function submit(wizard: WizardContextValue) {
    if (!trimmedName || !runtime || sending.current || packageReadPending.current) return;
    sending.current = true;
    wizard.setIsSubmitting(true);
    setFailure("");
    let result: Assistant;
    try {
      const assignments = {
        ...access.tools,
        skillIds: access.skills.map(skill => skill.id),
      };
      const target = {
        accountId,
        ...runtime,
        ...(Object.values(assignments).some(ids => ids.length) && { access: assignments }),
      };
      result = await (packageDraft ? importPackage({
        ...target,
        requestId: packageDraft.requestId,
        package: { ...packageDraft.value, profile: { ...packageDraft.value.profile, name: trimmedName, avatar } },
      }) : create({ ...target, name: trimmedName, profileSetup: true, avatar })).unwrap();
    } catch (error) {
      sending.current = false;
      if (mounted.current) {
        setFailure(errorText(error));
        wizard.setIsSubmitting(false);
      }
      return;
    }
    // Keep the completed submission locked until navigation unmounts the wizard.
    if (mounted.current) onCreated(result.id, result.teamId);
  }
  let modelFailure = "";
  if (!loadingSpaces && !loadingProviders && !isFetching) {
    if (!availableProvider) modelFailure = "Enable a provider to create a mate.";
    else if (catalogError) modelFailure = errorText(catalogError);
    else if (!model) modelFailure = "No models are available for this provider.";
  }
  const styleReady = !!trimmedName && !readingPackage;
  const executionReady = styleReady && !!runtime;

  function renderStep(wizard: WizardContextValue, label: string, content: ReactNode) {
    const first = wizard.stepIndex === 0;
    const last = wizard.stepIndex === wizard.stepCount - 1;
    const busy = wizard.isSubmitting || submitting;
    return <form aria-label={packageDraft ? "Import mate" : "Create mate"}
      className="flex min-h-0 flex-1 flex-col text-primary-900 dark:text-primary-100"
      onSubmit={event => {
        event.preventDefault();
        if (busy || packageReadPending.current) return;
        if (last) {
          void submit(wizard);
          return;
        }
        const preview = avatarPreviewRef.current;
        const nameField = nameFieldRef.current;
        identityOrigin.current = first && styleReady && !reducedMotion && preview && nameField
          ? { avatar: preview.getBoundingClientRect(), name: nameField.getBoundingClientRect() }
          : null;
        wizard.goNext();
      }}>
      <div role="region" aria-label={label}
        className={`scroll-bounce -mx-1 min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-1 pb-4 ${first ? "pt-4" : "pt-0"}`}>
        {content}
        {!first && modelFailure && <p role="alert" className="text-sm text-danger">{modelFailure}</p>}
      </div>
      <footer className={first || last ? "mt-5 shrink-0" : "mt-5 shrink-0 pt-5"}>
        {failure && <p role="alert" className="mb-3 wrap-break-word text-sm text-danger">{failure}</p>}
        <div className="flex justify-end gap-2">
          {first ? SHOW_MATE_PACKAGE_ACTIONS && <>
            <Input ref={packageInput} type="file" accept=".mate.json,.json,application/json" aria-label="Mate package file" hidden
              onChange={event => void openPackage(event)} />
            <Button variant="secondary" isLoading={readingPackage} disabled={busy}
              leftIcon={<Import aria-hidden="true" className="size-4" />}
              onClick={() => packageInput.current?.click()}>Import mate</Button>
          </> : <Button variant="secondary" className="mr-auto" disabled={busy || teamEditorOpen}
            onClick={() => { identityOrigin.current = null; setFailure(""); wizard.goBack(); }}>Back</Button>}
          <Button variant="primary" type="submit" isLoading={busy} disabled={first ? !styleReady : !executionReady}>
            {last ? (packageDraft ? "Import mate" : "Create mate") : "Continue"}
          </Button>
        </div>
      </footer>
    </form>;
  }

  const identityTitle = <span ref={attachIdentity} className="flex min-w-0 flex-col items-center gap-1">
    <AssistantAvatar avatar={avatar} className={ASSISTANT_AVATAR_PREVIEW_SIZE} />
    <span className="max-w-full truncate font-semibold">{trimmedName}</span>
  </span>;

  const steps: WizardStep[] = [
    {
      id: "style",
      canNext: () => styleReady,
      render: wizard => renderStep(wizard, "Style", <>
        {packageFailure && <p role="alert" className="text-sm text-danger">{packageFailure}</p>}
        <AssistantAvatarPicker avatar={avatar} seed="creation-preview" variantHistory={variantHistory} onChange={setAvatar}
          previewRef={avatarPreviewRef}
          nameField={<Input ref={nameFieldRef} variant="bare" aria-label="Name" autoFocus required maxLength={100} value={name}
            onChange={event => setName(event.target.value)} placeholder="Mate name" autoComplete="off"
            className="w-full py-1 text-center text-xl font-semibold" />} />
        {packageDraft && <section aria-label="Package preview" className="glass-card min-w-0 space-y-2 rounded-2xl p-4">
          <p className="break-words text-xs text-primary-500" aria-live="polite">{packageDraft.filename}</p>
          {packageDraft.value.profile.description && <p className="break-words text-sm">{packageDraft.value.profile.description}</p>}
          {packageDraft.value.requiredIntegrations?.map(id => <p key={id} className="text-sm text-primary-500">
            {assistantIntegrationName(id)} is requested by this package for {assistantIntegrationProvider(id) === "codex" ? "Codex" : "Claude"}.
          </p>)}
          <label className="block space-y-1.5 text-sm">
            <span>Package instructions</span>
            <Textarea value={packageDraft.value.profile.instructions} readOnly rows={4} />
          </label>
        </section>}
      </>),
    },
    {
      id: "execution",
      centerTitle: true,
      title: identityTitle,
      canNext: () => executionReady,
      canBack: () => !teamEditorOpen,
      render: wizard => renderStep(wizard, "Team & model", <div className="space-y-6 motion-safe:animate-[slide-fade-up_220ms_ease-out_140ms_both]">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label as="span" id={teamLabelId}>Team</Label>
            <Button variant="secondary" disabled={teamEditorOpen || loadingTeams} onClick={() => setTeamEditorOpen(true)}>New team</Button>
          </div>
          <Select aria-labelledby={teamLabelId} searchable={teamOptions.length >= 5} value={teamChoice} options={teamOptions}
            placeholder="Choose a team" disabled={teamEditorOpen} onChange={setTeamChoice} />
          {!!teamsError && <div role="alert" className="flex items-center gap-2 text-sm text-danger">
            <span>{errorText(teamsError)}</span>
            <Button variant="ghost" onClick={() => void refetchTeams()}>Retry teams</Button>
          </div>}
          {teamEditorOpen && <AssistantTeamEditor accountId={accountId} onCreated={onTeamCreated}
            onCancel={() => setTeamEditorOpen(false)} />}
        </div>
        <div className="space-y-3 pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label as="span">Provider</Label>
            <SegmentedTabs aria-label="Mate provider" semantics="radiogroup" value={providerId}
              options={MATE_PROVIDER_OPTIONS} onChange={value => {
                if (value === providerId) return;
                setProviderChoice(value);
                setModelId("");
                setAccessDraft(undefined);
              }} />
          </div>
          <div className="grid gap-3 sm:auto-cols-fr sm:grid-flow-col">
            <div className="flex min-w-0 flex-col gap-2">
              <Label as="span">Model</Label>
              <Select aria-label="Model" size="sm" searchable value={model?.id ?? ""} options={modelOptions}
                placeholder={isFetching ? "Loading models…" : "Choose a model"} disabled={!model} onChange={setModelId} />
            </div>
            {!!efforts.length && <div className="flex min-w-0 flex-col gap-2">
              <Label as="span">Effort</Label>
              <Select aria-label="Effort" size="sm" value={effort}
                options={efforts.map(value => ({ value, label: formatEffortLevel(value) }))} onChange={setEffortChoice} />
            </div>}
          </div>
        </div>
        {packageDraft?.value.requiredIntegrations?.filter(id => assistantIntegrationProvider(id) !== providerId).map(id => (
          <p key={id} className="text-sm text-primary-500">
            Choose {assistantIntegrationProvider(id) === "codex" ? "Codex" : "Claude"} to use the package’s {assistantIntegrationName(id)} integration.
          </p>
        ))}
        {missingTeam && <p role="alert" className="text-sm text-danger">The selected team is unavailable. Choose another team.</p>}
      </div>),
    },
    {
      id: "tools",
      centerTitle: true,
      title: identityTitle,
      render: wizard => renderStep(wizard, "Tools", space && <>
        <p className="text-sm text-primary-500">Choose the skills and tools this Mate can use with {variant === "codex" ? "Codex" : "Claude"}.</p>
        <AssistantCreationTools key={`${providerId}:${space.id}`} accountId={accountId} spaceId={space.id} providerId={providerId}
          required={packageDraft?.value.requiredIntegrations} selection={access} disabled={wizard.isSubmitting || submitting}
          onManagePlugins={onManagePlugins && (() => onManagePlugins(providerId))}
          onChange={update => {
            setAccessDraft(current => ({
              spaceId: space.id,
              providerId,
              selection: update(current?.spaceId === space.id && current.providerId === providerId ? current.selection : EMPTY_ACCESS),
            }));
            setFailure("");
          }} />
      </>),
    },
  ];

  return <WizardModal open title="New mate" steps={steps} onOpenChange={open => { if (!open) onClose(); }}
    height="33.25rem" className="max-w-xl"
    backdropClassName="bg-primary/85 dark:bg-primary-950/68" />;
}
