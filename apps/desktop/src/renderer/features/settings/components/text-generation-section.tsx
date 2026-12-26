import {
  AUTOMATIC_TEXT_MODELS,
  textGenerationChoice,
  type TextGenerationChoice,
} from "@mains/contracts/text-generation";
import { Button, Select, Text, type SelectOption } from "@/components/ui";
import { useProviderModelCatalog } from "@/features/workspace/hooks/use-provider-model-catalog";
import { formatEffortLevel } from "@/lib/format";
import { formatModelDisplayName, getModelPrettyName } from "@/lib/model-display";
import { getModelIcon } from "@/lib/model-icons";
import type { ProviderVariantDescriptor } from "@/lib/provider-variants";
import type { TextGenerationConfig } from "../../../../shared/adapter.types";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { SettingsRow, SettingsSection } from "./settings-layout";

const AUTOMATIC: SelectOption = { value: "", label: "Automatic" };

/** Which model writes the chat title, commit message and pull request while this provider is active in the chat. */
export function TextGenerationSection({ agent, config, disabled, onChange }: {
  agent: ProviderVariantDescriptor;
  config: TextGenerationConfig;
  disabled: boolean;
  onChange: (choice: TextGenerationChoice) => void;
}) {
  const { variant, label } = agent;
  const catalog = useProviderModelCatalog(agent.providerId, variant, false);
  const modelLabel = (model: { displayName: string; description?: string }) =>
    formatModelDisplayName(getModelPrettyName(model, variant), variant);
  // Cursor lists its own Auto as a model. Automatic already means that.
  const models = catalog.selectableModels.filter((model) => variant !== "cursor" || model.id !== "default");
  const modelOptions = models.map((model): SelectOption => {
    const name = modelLabel(model);
    return { value: model.id, label: name, icon: getModelIcon(name, variant) };
  });
  const fixed: string | undefined = (AUTOMATIC_TEXT_MODELS as Partial<Record<string, string>>)[agent.providerId];
  const flagged = catalog.providerModels?.find((model) => model.isTextDefault);
  const automaticLabel = variant === "cursor" ? "Cursor Auto"
    : fixed ? formatModelDisplayName(fixed, variant) : flagged && modelLabel(flagged);
  const loaded = !!catalog.providerModels && !catalog.modelsError;

  const { model, effort } = textGenerationChoice(config);
  const saved = catalog.providerModels?.find((item) => item.id === model);
  const levels = saved?.supportedEffortLevels ?? [];
  const efforts = effort && !levels.includes(effort) ? [...levels, effort] : levels;
  const options = [{ ...AUTOMATIC, description: automaticLabel }, ...modelOptions];
  // A choice the catalog no longer offers stays visible until the user replaces it.
  if (model && !options.some((option) => option.value === model)) {
    options.push({ value: model, label: saved ? modelLabel(saved)
      : `${formatModelDisplayName(model, variant)}${loaded ? " (unavailable)" : ""}` });
  }

  return (
    <SettingsSection {...SETTINGS_SEARCH.pi.textGeneration}>
      <SettingsRow title="Model" description="Writes chat titles, commit messages, and pull request titles and descriptions.">
        <div className="flex flex-wrap gap-2 md:justify-end">
          {model && efforts.length > 0 && (
            <Select
              aria-label="Text generation effort"
              className="min-w-32"
              value={effort ?? ""}
              options={[AUTOMATIC, ...efforts.map((level) => ({ value: level, label: formatEffortLevel(level) }))]}
              disabled={disabled}
              onChange={(level) => onChange(level ? { model, effort: level } : { model })}
            />
          )}
          <Select
            aria-label="Text generation model"
            value={model ?? ""}
            options={options}
            searchable={options.length > 8}
            searchPlaceholder="Search models"
            disabled={disabled}
            onChange={(id) => {
              const supported = models.find((item) => item.id === id)?.supportedEffortLevels;
              onChange(id ? { model: id, ...(effort && supported?.includes(effort) ? { effort } : {}) } : {});
            }}
          />
        </div>
      </SettingsRow>
      {!!catalog.modelsError && (
        <div className="flex items-center justify-between gap-3 pb-3">
          <Text role="alert" size="xs">Could not load {label} models.</Text>
          <Button variant="ghost" disabled={catalog.isFetchingModels} onClick={() => void catalog.refetchModels()}>Retry</Button>
        </div>
      )}
    </SettingsSection>
  );
}
