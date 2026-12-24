import { codexPermissionValue, codexPermissionPatch } from "@mains/contracts/codex-permissions";
import { useEffect, useMemo, useCallback } from "react";
import { useProviderModelCatalog } from "./use-provider-model-catalog";
import {
  useGetProviderCommandsQuery,
  useGetProviderSkillsQuery,
  useGetProviderByIdQuery,
} from "@/lib/redux/api/providersApi";
import { rememberModelDisplayName, setWorkspaceModel } from "@/lib/redux/slices/workspaceSlice";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { getModelPrettyName } from "@/lib/model-display";
import {
  getProviderVariant,
  type ProviderVariant,
} from "@/lib/provider-variants";
import { resolveEffortSelection } from "@/features/workspace/lib/resolve-effort";
import { resolveServiceTier, serviceTierOptions } from "../lib/resolve-service-tier";
import type { RunSettingConfig, SettingsChangeSource } from "@mains/contracts/run-settings";

export function useProviderModels(
  activeProviderId: string,
  variant: ProviderVariant,
  externalSelectedModel?: string,
  externalOnModelChange?: (model: string, source?: SettingsChangeSource) => void,
  workspacePath?: string,
  conversationConfig?: RunSettingConfig,
  onConfigChange?: (patch: RunSettingConfig, source?: SettingsChangeSource) => unknown,
  settingsReady = true,
  providerInactive = false,
) {
  const dispatch = useAppDispatch();
  const caps = getProviderVariant(variant);

  const skipDiscovery = !activeProviderId || providerInactive;
  const persistedModel = useAppSelector(
    (state) =>
      state.workspace.selectedModelByProvider[activeProviderId],
  );

  const { providerModels, isLoadingModels, isFetchingModels, modelsError, refetchModels,
    selectableModels, modelDisplayNames, modelEffortLevelsByDisplayName } = useProviderModelCatalog(activeProviderId, variant, skipDiscovery);

  const { currentData: providerCommands = [], isLoading: isLoadingCommands } =
    useGetProviderCommandsQuery(
      { id: activeProviderId, workspacePath },
      { skip: skipDiscovery },
    );

  const { currentData: providerSkills = [], isLoading: isLoadingSkills } =
    useGetProviderSkillsQuery(
      { id: activeProviderId, workspacePath },
      { skip: skipDiscovery || !caps.supportsSkills },
    );

  const { currentData: providerData } = useGetProviderByIdQuery(activeProviderId, {
    skip: !activeProviderId,
  });
  const config = (conversationConfig ?? providerData?.config ?? {}) as Record<string, any>;

  const permissionMode: string = activeProviderId === "codex" ? codexPermissionValue(config) : config[caps.permissionKey] ?? caps.permissionDefault;
  const thinkingMode = caps.thinkingCoupledToEffort
    ? !!config[caps.effortKey]
    : !!config.thinkingMode;
  // Codex maps "fast mode" to its "fast" service tier (canonical id from
  // model/list; Codex's request_value forwards it to OpenAI as "priority").
  // Accept both ids so it stays consistent with whatever the Settings dropdown
  // persists, and so legacy installs that stored "priority" still register.
  const fastMode = caps.fastMode.kind === "serviceTier"
    ? caps.fastMode.match.includes((config[caps.fastMode.key] as string) ?? "")
    : !!config[caps.fastMode.key];
  // ultracode is a Claude-only boolean flag (xhigh + dynamic-workflow
  // orchestration). It's the single source of truth; the displayed effort
  // level is folded to "ultracode" so the dropdown shows it as selected.
  const ultracode = caps.supportsUltracode && !!config.ultracode;
  const effortLevel: string = !caps.thinkingCoupledToEffort && ultracode
    ? "ultracode"
    : config[caps.effortKey] || "";
  const planMode: boolean = caps.supportsPlanMode && !!config.planMode;
  const goalMode: boolean = caps.supportsGoalMode && !!config.goalMode;

  const handlePermissionModeChange = useCallback(async (mode: string) => {
    await onConfigChange?.(activeProviderId === "codex" ? codexPermissionPatch(mode) : { [caps.permissionKey]: mode });
  }, [activeProviderId, caps, onConfigChange]);

  const handlePlanModeToggle = useCallback(async () => {
    await onConfigChange?.({ planMode: !planMode, ...(!planMode ? { goalMode: false } : {}) });
  }, [planMode, onConfigChange]);

  const handleGoalModeToggle = useCallback(async () => {
    const enabling = !goalMode;
    await onConfigChange?.({ goalMode: enabling, ...(enabling ? { planMode: false } : {}) });
  }, [goalMode, onConfigChange]);

  const handleThinkingModeToggle = useCallback(async () => {
    const enabling = !thinkingMode;
    await onConfigChange?.({ thinkingMode: enabling,
      ...(enabling ? {} : { ultracode: false, [caps.effortKey]: "" }) });
  }, [thinkingMode, onConfigChange, caps]);

  const handleFastModeToggle = useCallback(async () => {
    // Codex toggles the "fast" service tier on/off (canonical id from
    // model/list); other variants keep the simple boolean.
    const patch: RunSettingConfig = caps.fastMode.kind === "serviceTier"
      ? { [caps.fastMode.key]: fastMode ? "" : caps.fastMode.on }
      : { [caps.fastMode.key]: !fastMode };
    await onConfigChange?.(patch);
  }, [fastMode, onConfigChange, caps]);

  const handleEffortLevelChange = useCallback(async (level: string, source: SettingsChangeSource = "user") => {
    let patch: RunSettingConfig;
    if (caps.thinkingCoupledToEffort) {
      // These providers store the effort directly; thinking is inferred from it.
      // `thinkingMode` still rides along as the record of intent — without it,
      // clearing the level is indistinguishable from never having chosen one
      // and the clamp effect seeds the default straight back.
      patch = { [caps.effortKey]: level, thinkingMode: !!level };
    } else if (caps.supportsUltracode && level === "ultracode") {
      // ultracode is stored as a boolean. It implies xhigh + workflow
      // orchestration, so clear effortLevel and let the driver send it via
      // settings.ultracode instead of options.effort.
      patch = { thinkingMode: true, ultracode: true, effortLevel: "" };
    } else {
      // Claude/Cursor use thinkingMode + effortLevel. Any non-ultracode
      // selection (including "Off") turns ultracode back off.
      patch = { thinkingMode: !!level, effortLevel: level, ultracode: false };
    }
    await onConfigChange?.(patch, source);
  }, [onConfigChange, caps]);

  const selectedModel = externalSelectedModel ?? persistedModel ?? "";
  const setSelectedModel = useCallback(
    (model: string, source: SettingsChangeSource = "user") => {
      if (externalOnModelChange) externalOnModelChange(model, source);
      else dispatch(setWorkspaceModel({ providerId: activeProviderId, model }));
    },
    [externalOnModelChange, dispatch, activeProviderId],
  );

  const selectedModelInfo = useMemo(() => {
    if (providerModels) {
      return providerModels.find((m) => m.id === selectedModel) ?? null;
    }
    return null;
  }, [providerModels, selectedModel]);

  // Some provider IDs are opaque. Keep the picker's label when discovery
  // stops, including when the user reopens the chat after a restart.
  const backendId = useAppSelector((state) => state.backends?.activeBackendId ?? "local");
  const labelKey = JSON.stringify([backendId, activeProviderId, selectedModel]);
  const savedLabel = useAppSelector((state) => state.workspace.modelDisplayNameByKey[labelKey]);
  const catalogLabel = selectedModelInfo && getModelPrettyName(selectedModelInfo, variant);
  useEffect(() => {
    if (!providerInactive && catalogLabel && catalogLabel !== savedLabel) {
      dispatch(rememberModelDisplayName({ key: labelKey, name: catalogLabel }));
    }
  }, [dispatch, providerInactive, catalogLabel, savedLabel, labelKey]);

  const selectedModelDisplayName = catalogLabel ?? (providerInactive
    ? savedLabel || selectedModel || caps.label
    : providerModels ? selectedModel : "");

  const serviceTiers = useMemo(() => caps.fastMode.kind === "serviceTier"
    ? serviceTierOptions(selectedModelInfo?.serviceTiers) : [], [caps, selectedModelInfo]);
  const serviceTier = resolveServiceTier(config.serviceTier, serviceTiers);
  const handleServiceTierChange = useCallback(async (id: string, source: SettingsChangeSource = "user") => {
    if (serviceTiers.some((tier) => tier.id === id)) await onConfigChange?.({ serviceTier: id }, source);
  }, [serviceTiers, onConfigChange]);

  useEffect(() => {
    if (!settingsReady || caps.fastMode.kind !== "serviceTier" || !selectedModelInfo || isFetchingModels || modelsError) return;
    if (config.serviceTier && config.serviceTier !== serviceTier) {
      void handleServiceTierChange(serviceTier, "automatic");
    }
  }, [settingsReady, caps, selectedModelInfo, isFetchingModels, modelsError, config.serviceTier, serviceTier, handleServiceTierChange]);

  useEffect(() => {
    if (!settingsReady || !providerModels || providerModels.length === 0) return;
    const selectCatalogDefault = () => {
      const defaultModel =
        providerModels.find((m) => m.isDefault) ?? providerModels[0];
      setSelectedModel(defaultModel.id, "automatic");
    };
    if (!selectedModel) {
      selectCatalogDefault();
      return;
    }
    // The pick is persisted (localStorage) indefinitely, but providers rotate
    // their catalogs every few months and retired ids drop off `listModels`.
    // Re-anchor on the live default instead of sending a dead id to the CLI.
    // Guarded on a settled fetch so an auth failure or an in-flight refetch
    // can't clobber a still-valid selection.
    if (isFetchingModels || modelsError) return;
    if (!providerModels.some((m) => m.id === selectedModel)) selectCatalogDefault();
  }, [settingsReady, providerModels, selectedModel, setSelectedModel, isFetchingModels, modelsError]);

  // Clamp effort level when switching to a model that doesn't support the
  // current level. The rules live in resolveEffortSelection; this effect only
  // applies the verdict.
  //
  // `thinkingDisabled` reads the *raw* stored flag rather than the derived
  // `thinkingMode` above: for the coupled variants that value is inferred from
  // the effort level itself, so it reads false whenever nothing is stored and
  // would block the very seeding this effect exists to do.
  useEffect(() => {
    if (!settingsReady || !selectedModelInfo) return;
    if (caps.variant === "pi") {
      // An empty preference lets Pi choose. Only clear an incompatible choice
      // when discovery succeeded, never on a failed or still-pending probe.
      const levels = selectedModelInfo.supportedEffortLevels;
      if (!isFetchingModels && !modelsError && levels && effortLevel && !levels.includes(effortLevel)) {
        handleEffortLevelChange("", "automatic");
      }
      return;
    }
    const resolution = resolveEffortSelection({
      supportedEffortLevels: selectedModelInfo.supportedEffortLevels,
      effortLevel,
      ultracode,
      thinkingDisabled: config.thinkingMode === false,
      effortDefault: caps.effortDefault,
    });
    if (resolution) handleEffortLevelChange(resolution.effortLevel, "automatic");
  }, [
    settingsReady,
    selectedModelInfo,
    isFetchingModels,
    modelsError,
    effortLevel,
    ultracode,
    config.thinkingMode,
    handleEffortLevelChange,
    caps,
  ]);

  const handleModelChange = useCallback(
    (prettyName: string) => {
      const model = selectableModels.find((m) => getModelPrettyName(m, variant) === prettyName);
      if (model) {
        setSelectedModel(model.id);
        return;
      }
      setSelectedModel(prettyName);
    },
    [selectableModels, setSelectedModel, variant],
  );

  return {
    selectedModel,
    selectedModelDisplayName,
    modelDisplayNames,
    modelEffortLevelsByDisplayName,
    isLoadingModels: isLoadingModels || (!providerModels && isFetchingModels) || !settingsReady,
    isFetchingModels,
    handleModelChange,
    providerCommands,
    isLoadingCommands,
    providerSkills,
    isLoadingSkills,
    modelsError,
    refetchModels,
    permissionMode,
    handlePermissionModeChange,
    thinkingMode,
    handleThinkingModeToggle,
    fastMode,
    handleFastModeToggle,
    serviceTier,
    serviceTiers,
    handleServiceTierChange,
    effortLevel,
    handleEffortLevelChange,
    supportsUltracode:
      caps.supportsUltracode &&
      !!selectedModelInfo?.supportedEffortLevels?.includes("xhigh" as any),
    selectedModelInfo,
    planMode,
    handlePlanModeToggle,
    goalMode,
    handleGoalModeToggle,
  };
}
