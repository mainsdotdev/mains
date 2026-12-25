import { useCallback, useState, type ComponentProps, type Dispatch, type SetStateAction } from "react";
import { MODE_COMPOSER_CONTROLS, type ModeId } from "@mains/contracts/modes";
import { pickRunSettingConfig, type RunSettingConfig } from "@mains/contracts/run-settings";
import { ModelSelectDropdown } from "@/components/ui";
import { getModelPrettyName } from "@/lib/model-display";
import { getProviderVariantById, pickDefaultEffort } from "@/lib/provider-variants";
import { useGetProviderByIdQuery } from "@/lib/redux/api/providersApi";
import type { Space } from "@/lib/redux/api/spaceApi";
import { useAppSelector } from "@/lib/redux/hooks";
import { providerSettingsKey } from "../../../../shared/ui-state-keys";
import { useProviderModelCatalog } from "../hooks/use-provider-model-catalog";
import type { ComposerHandoff } from "../lib/run-handoff";
import ComposerProviderList from "./composer-provider-list";

export interface HandoffTargets {
  spaces: Space[];
  disabled: boolean;
}

interface DraftChoice extends ComposerHandoff {
  runId: string;
  providerId: string;
  displayName: string;
}

type DropdownProps = ComponentProps<typeof ModelSelectDropdown>;

export interface HandoffPicker extends HandoffTargets {
  runId: string;
  choice?: DraftChoice;
  setChoice: Dispatch<SetStateAction<DraftChoice | undefined>>;
  changeConfig: (patch: RunSettingConfig) => void;
}

export function useHandoffPicker(mode: ModeId, runId?: string, targets?: HandoffTargets): HandoffPicker | undefined {
  const [choice, setChoice] = useState<DraftChoice>();
  const providerId = choice?.providerId;
  const { currentData: provider } = useGetProviderByIdQuery(providerId ?? "", { skip: !providerId });
  const remembered = useAppSelector((state) => providerId
    ? state.workspace.lastRunSettingsByProvider[providerSettingsKey(state.backends?.activeBackendId, providerId)]?.config
    : undefined);
  const changeConfig = useCallback((patch: RunSettingConfig) => {
    setChoice((prev) => prev && prev.targetSpaceId === choice?.targetSpaceId ? {
      ...prev, selection: { ...prev.selection, config: { ...prev.selection.config, ...patch } },
    } : prev);
  }, [choice?.targetSpaceId]);
  if (choice && (choice.runId !== runId || !targets?.spaces.some((space) =>
    space.id === choice.targetSpaceId && space.providerId === choice.providerId))) {
    setChoice(undefined);
  }
  if (!runId || !targets?.spaces.length) return;
  const picker = { ...targets, runId, setChoice, changeConfig };
  if (!choice) return picker;

  // A staged provider has its own defaults. Never copy permissions from the
  // disabled chat, or resume a previous chat's Plan or Goal mode.
  const caps = getProviderVariantById(choice.providerId)!;
  const defaults = remembered ?? (provider && pickRunSettingConfig(provider.config ?? {}));
  const permissionKey = caps.permissionKey as keyof RunSettingConfig;
  const config: RunSettingConfig = {
    ...(defaults && MODE_COMPOSER_CONTROLS[mode].showPermissionControls && {
      [permissionKey]: defaults[permissionKey] ?? caps.permissionDefault,
      ...(caps.variant === "codex" && { permissionProfile: defaults.permissionProfile ?? "" }),
    }),
    ...(caps.fastMode.kind === "serviceTier"
      ? { serviceTier: defaults?.serviceTier ?? "" }
      : { fastMode: defaults?.fastMode ?? false }),
    ...choice.selection.config,
  };
  return { ...picker, choice: { ...choice, selection: { ...choice.selection, config } } };
}

/** Browsing only changes the menu. A model click stages the next send locally. */
export function HandoffModelSelect({
  picker, trigger, ...dropdown
}: Pick<DropdownProps, "isOpen" | "onToggle" | "onClose" | "dropdownRef" | "openUpward" | "iconOnly" | "trigger"> & {
  picker: HandoffPicker;
}) {
  const { spaces, disabled, runId, choice, setChoice } = picker;
  const [browsing, setBrowsing] = useState<string>();
  if (!dropdown.isOpen && browsing) setBrowsing(undefined);
  const target = spaces.find((space) => space.id === (browsing ?? choice?.targetSpaceId)) ?? spaces[0];
  const descriptor = getProviderVariantById(target.providerId)!;
  const { variant } = descriptor;
  const { selectableModels, modelDisplayNames, modelEffortLevelsByDisplayName, isLoadingModels,
    isFetchingModels, providerModels } = useProviderModelCatalog(target.providerId, variant, !dropdown.isOpen);
  const selected = choice?.targetSpaceId === target.id ? choice : undefined;
  const thinkingMode = selected?.selection.thinkingMode ?? false;
  const pickModel = (displayName: string) => {
    if (disabled || selected?.displayName === displayName) return;
    const model = selectableModels.find((item) => getModelPrettyName(item, variant) === displayName);
    if (!model) return;
    const effort = pickDefaultEffort(model.supportedEffortLevels, descriptor.effortDefault);
    setChoice((prev) => ({ runId, providerId: target.providerId, targetSpaceId: target.id, displayName,
      selection: { model: model.id, effort, thinkingMode: !!effort || (variant === "claude" && thinkingMode),
        config: prev?.targetSpaceId === target.id ? prev.selection.config : undefined } }));
  };
  // The effort submenu can select a model and its effort in one interaction.
  const updateEffort = (effort: string, enabled: boolean) => {
    if (disabled) return;
    setChoice((prev) => prev?.targetSpaceId === target.id
      ? { ...prev, selection: { ...prev.selection, effort, thinkingMode: enabled } } : prev);
  };
  return (
    <ModelSelectDropdown {...dropdown}
      trigger={choice ? { variant: getProviderVariantById(choice.providerId)!.variant, model: choice.displayName,
        effortLevel: choice.selection.effort, thinkingMode: choice.selection.thinkingMode } : trigger}
      providerInactive={!choice}
      renderProviders={() => (
        <ComposerProviderList spaces={spaces} activeSpaceId={target.id} disabled={disabled} onSpaceChange={setBrowsing} />
      )}
      variant={variant}
      model={selected?.displayName ?? ""}
      models={modelDisplayNames}
      modelEffortLevelsByModel={modelEffortLevelsByDisplayName}
      isLoading={isLoadingModels || (!providerModels && isFetchingModels)}
      thinkingMode={thinkingMode}
      effortLevel={selected?.selection.effort ?? ""}
      onModelChange={pickModel}
      onEffortLevelChange={(level) => updateEffort(level, !!level)}
      onThinkingModeToggle={() => updateEffort("", !thinkingMode)}
    />
  );
}
