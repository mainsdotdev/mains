import { useEffect, useState } from "react";
import type { BackendDescriptor } from "@mains/contracts/backend";
import { CHANNELS } from "@mains/contracts/channels";
import {
  HOME_CARD_MAX_SELECTED_SOURCES, MANAGED_CLAUDE_HOME_CARDS_CAPABILITY, isHomeCardGenerationModel,
  type HomeCardFeedSettings, type HomeCardProviderId, type HomeCardSourceOption,
} from "@mains/contracts/mobile-home-cards";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { Button, Select, Text, Toggle, toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { getModelPrettyName, homeCardGenerationModels } from "@/lib/model-display";
import { getProviderVariantById } from "@/lib/provider-variants";
import { baseApi } from "@/lib/redux/api/baseApi";
import { useGetProviderModelsQuery } from "@/lib/redux/api/providersApi";
import { subscribeEvent } from "@/lib/transport";
import { SettingsDivider, SettingsRow, SettingsSection } from "./settings-layout";

function homeCardProviderArgs(providerId: HomeCardProviderId) {
  return providerId === PROVIDER_IDS.codex ? [] : [providerId];
}

const homeCardApi = baseApi.injectEndpoints({
  endpoints: builder => ({
    getHomeCardBackend: builder.query<BackendDescriptor, void>({
      query: () => ({ handler: CHANNELS.backend.describe }),
    }),
    getHomeCardSettings: builder.query<HomeCardFeedSettings, HomeCardProviderId>({
      query: providerId => ({ handler: CHANNELS.backend.getHomeCardSettings, args: homeCardProviderArgs(providerId) }),
      providesTags: (_result, _error, id) => [{ type: "HomeCardSettings", id }],
    }),
    listHomeCardSources: builder.query<HomeCardSourceOption[], HomeCardProviderId>({
      query: providerId => ({ handler: CHANNELS.backend.listHomeCardSources, args: homeCardProviderArgs(providerId) }),
    }),
    setHomeCardSettings: builder.mutation<HomeCardFeedSettings, { providerId: HomeCardProviderId; settings: HomeCardFeedSettings }>({
      query: ({ providerId, settings }) => ({ handler: CHANNELS.backend.setHomeCardSettings, args: [settings, ...homeCardProviderArgs(providerId)] }),
      invalidatesTags: (_result, _error, { providerId }) => [{ type: "HomeCardSettings", id: providerId }],
    }),
  }),
});
const cardLanguages = [
  { value: "en", label: "English" },
  { value: "en-US", label: "English (United States)" },
  { value: "en-GB", label: "English (United Kingdom)" },
  { value: "tr", label: "Turkish" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "it", label: "Italian" },
  { value: "pt", label: "Portuguese" },
  { value: "nl", label: "Dutch" },
  { value: "ru", label: "Russian" },
  { value: "hi", label: "Hindi" },
  { value: "ar", label: "Arabic" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "zh-Hans", label: "Chinese (Simplified)" },
  { value: "zh-Hant", label: "Chinese (Traditional)" },
];

interface HomeCardSettingsProps {
  providerId: HomeCardProviderId;
  providerEnabled: boolean;
}

export function HomeCardSettings({ providerId, providerEnabled }: HomeCardSettingsProps) {
  const isClaude = providerId === PROVIDER_IDS.claude;
  const backend = homeCardApi.useGetHomeCardBackendQuery(undefined, { skip: !isClaude });
  // Older backends ignore the provider argument and would return Codex settings.
  const supported = !isClaude || backend.currentData?.capabilities.includes(MANAGED_CLAUDE_HOME_CARDS_CAPABILITY) === true;
  const { currentData: data, isLoading, isError, refetch } = homeCardApi.useGetHomeCardSettingsQuery(providerId, { skip: !supported });
  const changeChannel = isClaude ? CHANNELS.backend.claudeHomeCardsChanged : CHANNELS.backend.homeCardsChanged;
  useEffect(() => {
    if (!supported) return;
    return subscribeEvent(changeChannel, (value) => {
      if ((value as { settingsRevision?: string } | undefined)?.settingsRevision) void refetch();
    });
  }, [changeChannel, refetch, supported]);

  return (
    <SettingsSection title="iPhone Home Cards">
      {supported && data ? <HomeCardPreferences key={`${providerId}:${JSON.stringify(data)}`} initial={data} providerId={providerId} providerEnabled={providerEnabled} />
        : <Text size="s">{backend.isLoading || isLoading ? "Loading Home Cards…"
          : !supported || isError ? "Home Cards settings are unavailable on this backend." : "Home Cards settings are unavailable."}</Text>}
    </SettingsSection>
  );
}

function HomeCardPreferences({ initial, providerId, providerEnabled }: HomeCardSettingsProps & { initial: HomeCardFeedSettings }) {
  const [settings, setSettings] = useState(initial);
  const [save, { isLoading }] = homeCardApi.useSetHomeCardSettingsMutation();
  const models = useGetProviderModelsQuery(providerId, { skip: !providerEnabled });
  const { data: sources, isFetching: checkingSources, isError: sourceError, refetch } = homeCardApi.useListHomeCardSourcesQuery(
    providerId, { skip: !providerEnabled, refetchOnMountOrArgChange: true, refetchOnFocus: true },
  );
  const update = (change: Partial<HomeCardFeedSettings>) => setSettings(current => ({ ...current, ...change }));
  const dirty = JSON.stringify(settings) !== JSON.stringify(initial);
  const connected = providerEnabled && !sourceError ? sources ?? [] : [];
  const pluginChoices = [
    ...connected.map(({ id, name }) => ({ value: id, label: name })),
    ...settings.sources.filter(id => !connected.some(option => option.id === id)).map(id => ({
      value: id,
      label: sources?.find(option => option.id === id)?.name ?? (id === "linear" ? "Linear" : id === "gmail" ? "Gmail" : "Unavailable plugin"),
      description: checkingSources ? undefined : "Saved selection",
    })),
  ];
  const language = settings.language ?? "en";
  const languageChoices = cardLanguages.some(option => option.value === language)
    ? cardLanguages : [...cardLanguages, { value: language, label: language }];
  const { model: savedModel, ...preferences } = settings;
  const model = isHomeCardGenerationModel(savedModel) ? savedModel : "";
  const enabled = settings.enabled && !!model;
  const isClaude = providerId === PROVIDER_IDS.claude;
  const variant = getProviderVariantById(providerId)?.variant;
  const catalog = (models.data ?? []).filter(item => isHomeCardGenerationModel(item.id));
  const selectedModel = catalog.find(item => item.id === model);
  const selectedLabel = selectedModel ? getModelPrettyName(selectedModel, variant) : model;
  const modelChoices = homeCardGenerationModels(catalog, providerId)
    .map(item => ({ value: item.id, label: getModelPrettyName(item, variant) }));

  const submit = async () => {
    if (!dirty || isLoading) return;
    try {
      const saved = await save({ providerId, settings: { ...preferences, enabled, ...(model && { model }) } }).unwrap();
      setSettings(saved);
      toast.success("Home Cards settings saved");
    } catch (error) {
      toast.error(extractErrorMessage(error, "Could not save Home Cards settings"));
    }
  };

  return (
    <form aria-label="Home Cards settings" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <SettingsRow title="Prepare Home Cards" description={model
        ? "Prepare and show cards on paired iPhones." : "Choose a generation model to enable Home Cards."}>
        <Toggle aria-label="Prepare Home Cards" enabled={enabled} disabled={isLoading || !model} onChange={enabled => update({ enabled })} />
      </SettingsRow>
      <SettingsDivider />
      <SettingsRow title="Available plugins" description={sourceError ? "Could not check plugin connections." :
        checkingSources ? "Checking plugin connections…" : !connected.length ? "No connected plugins available for Home Cards." :
          `Choose up to ${HOME_CARD_MAX_SELECTED_SOURCES} connected plugins.`}>
        <div className="flex w-full items-start gap-2 md:w-96 lg:w-[32rem]">
          <div className="min-w-0 flex-1">
            <Select aria-label="Home Cards plugins" multiple size="sm" options={pluginChoices} value={settings.sources}
              onChange={sources => update({ sources })} maxSelected={HOME_CARD_MAX_SELECTED_SOURCES}
              placeholder="Select plugins" searchPlaceholder="Search plugins" emptyMessage="No matching plugins"
              selectionLabel={count => `${count} of ${HOME_CARD_MAX_SELECTED_SOURCES} selected`} disabled={isLoading} />
          </div>
          {providerEnabled && <Button variant="secondary" disabled={checkingSources} onClick={() => { void refetch(); }}>Refresh</Button>}
        </div>
      </SettingsRow>
      <SettingsDivider />
      <SettingsRow title="Generation model" description={isClaude
        ? "Choosing a model shares short previews from the selected plugins with Claude for summaries."
        : "Choosing a model shares short previews from the selected plugins with Codex for summaries and illustrations."}>
        <Select aria-label="Home Cards generation model" options={modelChoices} value={model} placeholder={selectedLabel || "Select a model"} disabled={isLoading}
          onChange={model => update({ model, enabled })} />
      </SettingsRow>
      <SettingsDivider />
      <SettingsRow title="Time zone" description="Uses this computer’s system time zone.">
        <Text size="s" aria-label="Home Cards time zone">{settings.timeZone}</Text>
      </SettingsRow>
      <SettingsDivider />
      <SettingsRow title="Card language">
        <Select aria-label="Home Cards language" value={language} options={languageChoices} disabled={isLoading}
          onChange={language => update({ language })} />
      </SettingsRow>
      <SettingsDivider />
      <SettingsRow title="Save Home Cards settings">
        <Button type="submit" variant="primary" disabled={!dirty} isLoading={isLoading}>Save</Button>
      </SettingsRow>
    </form>
  );
}
