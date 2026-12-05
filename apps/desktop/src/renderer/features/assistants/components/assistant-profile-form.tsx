import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type {
  AssistantAvatar as Avatar,
  AssistantTeam,
} from "@mains/contracts/assistants";
import { PR_REVIEWER_PROFILE, type MatePackage } from "@mains/contracts/mate-packages";
import { assistantIntegrationName, assistantIntegrationProvider } from "@mains/contracts/assistants";
import {
  useGetSpacesQuery,
  useGetProviderModelsQuery,
  useGetProvidersQuery,
} from "@/lib/redux/api";
import type { ModelInfo } from "@/lib/redux/api/providersApi";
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
  ModelSelectDropdown,
  Textarea,
} from "@/components/ui";
import { getModelPrettyName } from "@/lib/model-display";
import { AssistantAvatarPicker } from "./assistant-avatar-picker";
import { AssistantCreationHeader } from "./assistant-profile-header";
import { AssistantTeamEditor } from "./assistant-team-editor";
import { DEFAULT_ROBOT_AVATAR } from "../lib/assistant-robot-presets";
import { errorText } from "../lib/assistant-ui";
import { downloadMatePackage, readMatePackageFile } from "../lib/mate-package-file";

const MATE_PROVIDER_OPTIONS = [
  { value: "claude_code", label: "Claude" },
  { value: "codex", label: "Codex" },
] as const;

export function AssistantProfileForm({
  accountId,
  onCreated,
  onClose,
}: {
  accountId: string;
  onCreated(id: string, teamId: string | null): void;
  onClose(): void;
}) {
  const { data: spaces = [] } = useGetSpacesQuery();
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
  const [thinking, setThinking] = useState(true);
  const effort = thinking
    ? efforts.includes(effortChoice)
      ? effortChoice
      : (efforts[0] ?? "")
    : "";
  const [avatar, setAvatar] = useState<Avatar>(DEFAULT_ROBOT_AVATAR);
  const [name, setName] = useState("");
  const trimmedName = name.trim();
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
  const [modelMenu, setModelMenu] = useState(false);
  const modelRef = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const modelsByName = new Map<string, ModelInfo>();
  for (const candidate of models) {
    const label = getModelPrettyName(candidate, variant) || candidate.id;
    if (!modelsByName.has(label)) modelsByName.set(label, candidate);
  }
  const modelName = model
    ? getModelPrettyName(model, variant) || model.id
    : "Choose a model";
  const levels = Object.fromEntries(
    Array.from(modelsByName, ([label, candidate]) => [
      label,
      candidate.supportedEffortLevels,
    ]),
  );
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
      setFailure("");
    } catch (error) {
      if (mounted.current) setPackageFailure(errorText(error));
    } finally {
      packageReadPending.current = false;
      if (mounted.current) setReadingPackage(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (
      !trimmedName ||
      !space ||
      !model ||
      isFetching ||
      loadingProviders ||
      !availableProvider ||
      sending.current ||
      packageReadPending.current ||
      teamEditorOpen ||
      missingTeam
    )
      return;
    sending.current = true;
    setFailure("");
    try {
      const target = {
        accountId,
        teamId: teamChoice || null,
        spaceId: space.id,
        model: model.id,
        effort,
      };
      const result = await (packageDraft ? importPackage({
        ...target,
        requestId: packageDraft.requestId,
        package: { ...packageDraft.value, profile: { ...packageDraft.value.profile, name: trimmedName, avatar } },
      }) : create({ ...target, name: trimmedName, profileSetup: true, avatar })).unwrap();
      if (mounted.current) onCreated(result.id, result.teamId);
    } catch (error) {
      if (mounted.current) setFailure(errorText(error));
    } finally {
      sending.current = false;
    }
  }
  return (
    <form
      onSubmit={submit}
      aria-label={packageDraft ? "Import mate" : "Create mate"}
      className="mx-auto flex w-full max-w-xl flex-col gap-6 px-6 py-8 text-primary-900 sm:py-12 dark:text-primary-100"
    >
      <AssistantCreationHeader name={name} avatar={avatar} onClose={onClose} />
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <Input ref={packageInput} type="file" accept=".mate.json,.json,application/json" aria-label="Mate package file" hidden
            onChange={event => void openPackage(event)} />
          <Button type="button" variant="secondary" isLoading={readingPackage} disabled={submitting || readingPackage}
            onClick={() => packageInput.current?.click()}>{packageDraft ? "Choose another package" : "Import package"}</Button>
          <Button type="button" variant="ghost" onClick={() => downloadMatePackage(PR_REVIEWER_PROFILE, ["github"])}>Download PR Reviewer package</Button>
        </div>
        {packageFailure && <p role="alert" className="text-sm text-danger">{packageFailure}</p>}
        <AssistantAvatarPicker
          avatar={avatar}
          seed="creation-preview"
          onChange={setAvatar}
          nameField={
            <Input
              variant="bare"
              aria-label="Name"
              autoFocus
              required
              disabled={submitting}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Mate name"
              autoComplete="off"
              className="w-full py-1 text-center text-2xl font-semibold placeholder:text-primary-500/90 dark:placeholder:text-primary-500/90"
            />
          }
        />
        {packageDraft && <section aria-label="Package preview" className="glass-card min-w-0 space-y-2 rounded-2xl p-4">
          <p className="break-words text-xs text-primary-500" aria-live="polite">{packageDraft.filename}</p>
          {packageDraft.value.profile.description && <p className="break-words text-sm">{packageDraft.value.profile.description}</p>}
          {packageDraft.value.requiredIntegrations?.map(id => <p key={id} className="text-sm text-primary-500">
            {providerId === assistantIntegrationProvider(id)
              ? `Assign ${assistantIntegrationName(id)} in Mate Details → Tools after importing.`
              : `Choose ${assistantIntegrationProvider(id) === "codex" ? "Codex" : "Claude"} to use the package’s ${assistantIntegrationName(id)} integration.`}
          </p>)}
          <label className="block space-y-1.5 text-sm">
            <span>Package instructions</span>
            <Textarea value={packageDraft.value.profile.instructions} readOnly rows={5} />
          </label>
        </section>}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <Label as="span" id={teamLabelId}>
              Team
            </Label>
            <Button
              type="button"
              variant="secondary"
              disabled={teamEditorOpen || loadingTeams || submitting}
              onClick={() => {
                setTeamEditorOpen(true);
                setModelMenu(false);
              }}
            >
              New team
            </Button>
          </div>
          <Select
            aria-labelledby={teamLabelId}
            searchable
            value={teamChoice}
            options={teamOptions}
            placeholder="Choose a team"
            disabled={teamEditorOpen || submitting}
            onChange={setTeamChoice}
          />
          {!!teamsError && (
            <div
              role="alert"
              className="flex items-center gap-2 text-sm text-danger"
            >
              <span>{errorText(teamsError)}</span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void refetchTeams()}
              >
                Retry teams
              </Button>
            </div>
          )}
          {teamEditorOpen && (
            <AssistantTeamEditor
              accountId={accountId}
              onCreated={onTeamCreated}
              onCancel={() => setTeamEditorOpen(false)}
            />
          )}
        </div>
        <div className="dark:bg-primary-900 bg-primary-50 space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="text-sm">Provider</span>
            <SegmentedTabs
            className="dark:bg-primary-800 bg-primary-200"
              aria-label="Mate provider"
              semantics="radiogroup"
              value={providerId}
              options={MATE_PROVIDER_OPTIONS}
              onChange={(value) => {
                if (value === providerId) return;
                setProviderChoice(value);
                setModelId("");
                setModelMenu(false);
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-sm">Model & effort</span>
            <ModelSelectDropdown
              triggerClassName="bg-primary-200 hover:bg-primary-300/60 dark:bg-primary/6"
              model={modelName}
              models={Array.from(modelsByName.keys())}
              modelEffortLevelsByModel={levels}
              onModelChange={(value) =>
                setModelId(modelsByName.get(value)?.id ?? "")
              }
              thinkingMode={!!effort}
              effortLevel={effort}
              onEffortLevelChange={(value) => {
                setEffortChoice(value);
                setThinking(true);
              }}
              onThinkingModeToggle={() => setThinking(!thinking)}
              allowUltracode={false}
              openUpward
              maxMenuHeight={224}
              isOpen={modelMenu}
              onToggle={() => setModelMenu(!modelMenu)}
              onClose={() => setModelMenu(false)}
              dropdownRef={modelRef}
              isLoading={isFetching}
              variant={variant}
            />
          </div>
        </div>
        {!!(
          failure ||
          catalogError ||
          (!loadingProviders && !availableProvider)
        ) && (
          <p role="alert" className="text-sm text-danger">
            {failure ||
              (catalogError
                ? errorText(catalogError)
                : "Enable a provider to create a mate.")}
          </p>
        )}
      </div>
      <div className="pt-1">
        <Button
          variant="primary"
          fullWidth
          type="submit"
          isLoading={submitting}
          disabled={
            !trimmedName ||
            isFetching ||
            loadingProviders ||
            !availableProvider ||
            !space ||
            !model ||
            missingTeam ||
            teamEditorOpen ||
            readingPackage
          }
        >
          {packageDraft ? "Import mate" : "Create mate"}
        </Button>
      </div>
    </form>
  );
}
