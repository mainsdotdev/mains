import { useEffect, useState } from "react";
import { CHANNELS } from "@mains/contracts/channels";
import { HOME_CARD_MAX_SELECTED_SOURCES, isHomeCardGenerationModel, type HomeCardFeedSettings, type HomeCardSourceOption } from "@mains/contracts/mobile-home-cards";
import { Button, Select, Text, Toggle, toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { baseApi } from "@/lib/redux/api/baseApi";
import { useGetProviderModelsQuery } from "@/lib/redux/api/providersApi";
import { subscribeEvent } from "@/lib/transport";
import { SettingsDivider, SettingsRow, SettingsSection } from "./settings-layout";

const homeCardApi = baseApi.injectEndpoints({
  endpoints: builder => ({
    getHomeCardSettings: builder.query<HomeCardFeedSettings, void>({
      query: () => ({ handler: CHANNELS.backend.getHomeCardSettings }),
      providesTags: ["HomeCardSettings"],
    }),
    listHomeCardSources: builder.query<HomeCardSourceOption[], void>({
      query: () => ({ handler: CHANNELS.backend.listHomeCardSources }),
    }),
    setHomeCardSettings: builder.mutation<HomeCardFeedSettings, HomeCardFeedSettings>({
      query: settings => ({ handler: CHANNELS.backend.setHomeCardSettings, args: [settings] }),
      invalidatesTags: ["HomeCardSettings"],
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

export function CodexHomeCardSettings({ providerEnabled }: { providerEnabled: boolean }) {
  const { data, isLoading, isError, refetch } = homeCardApi.useGetHomeCardSettingsQuery(undefined, { refetchOnFocus: true });
  useEffect(() => subscribeEvent(CHANNELS.backend.homeCardsChanged, (value) => {
    if ((value as { settingsRevision?: string } | undefined)?.settingsRevision) void refetch();
  }), [refetch]);
  return (
    <SettingsSection title="iPhone Home Cards">
      {data ? <HomeCardPreferences key={JSON.stringify(data)} initial={data} providerEnabled={providerEnabled} />
        : <Text size="s">{isError ? "Home Cards settings are unavailable on this backend." : isLoading ? "Loading Home Cards…" : "Home Cards settings are unavailable."}</Text>}
    </SettingsSection>
  );
}

function HomeCardPreferences({ initial, providerEnabled }: { initial: HomeCardFeedSettings; providerEnabled: boolean }) {
  const [settings, setSettings] = useState(initial);
  const [save, { isLoading }] = homeCardApi.useSetHomeCardSettingsMutation();
  const models = useGetProviderModelsQuery("codex", { skip: !providerEnabled });
  const { data: sources, isFetching: checkingSources, isError: sourceError, refetch } = homeCardApi.useListHomeCardSourcesQuery(
    undefined, { skip: !providerEnabled, refetchOnMountOrArgChange: true, refetchOnFocus: true },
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
  const modelChoices = (models.data ?? []).filter(item => isHomeCardGenerationModel(item.id))
    .map(item => ({ value: item.id, label: item.displayName }));
  if (model && !modelChoices.some(item => item.value === model)) {
    modelChoices.push({ value: model, label: model });
  }

  const submit = async () => {
    if (!dirty || isLoading) return;
    try {
      const saved = await save({ ...preferences, enabled, ...(model && { model }) }).unwrap();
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
      <SettingsRow title="Generation model" description="Choosing a model shares short previews from the selected plugins with Codex for summaries and illustrations.">
        <Select aria-label="Home Cards generation model" options={modelChoices} value={model} placeholder="Select a model" disabled={isLoading}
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
