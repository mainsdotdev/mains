import { PROVIDER_VARIANTS } from "@/lib/provider-variants";
import { useGetProvidersByKindQuery } from "@/lib/redux/api/providersApi";
import { useGetSpacesQuery } from "@/lib/redux/api/spaceApi";

const pluginProviders = Object.values(PROVIDER_VARIANTS).filter((provider) => provider.supportsPlugins);

/** A provider has one catalog even when several active Spaces use it. */
export function usePluginProviders() {
  const spaces = useGetSpacesQuery();
  const runtimes = useGetProvidersByKindQuery("agent_runtime");
  const providers = pluginProviders.filter(({ providerId }) =>
    spaces.currentData?.some((space) => !space.isArchived && space.providerId === providerId) &&
    runtimes.currentData?.some((agent) => agent.isEnabled && agent.id === providerId),
  );
  const isLoading = spaces.isLoading || runtimes.isLoading;
  const disabledReason = providers.length ? undefined
    : isLoading ? "Checking plugin providers…"
    : spaces.isError || runtimes.isError ? "Could not load plugin providers."
    : "Enable Claude or Codex in Settings to use plugins.";

  return { providers, isLoading, disabledReason };
}
