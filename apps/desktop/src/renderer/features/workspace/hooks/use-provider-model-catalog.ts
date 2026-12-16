import { useEffect, useMemo } from "react";
import { appEvents } from "@/lib/transport";
import { useGetProviderModelsQuery } from "@/lib/redux/api/providersApi";
import { dedupeModelsByPrettyName, getModelPrettyName } from "@/lib/model-display";
import type { ProviderVariant } from "@/lib/provider-variants";

/** Read-only discovery, also used when browsing a possible handoff target. */
export function useProviderModelCatalog(activeProviderId: string, variant: ProviderVariant | undefined, skipDiscovery: boolean) {
  const {
    currentData: providerModels,
    isLoading: isLoadingModels,
    isFetching: isFetchingModels,
    error: modelsError,
    refetch: refetchModels,
  } = useGetProviderModelsQuery(activeProviderId, { skip: skipDiscovery });

  const selectableModels = useMemo(
    () => dedupeModelsByPrettyName(providerModels ?? [], variant),
    [providerModels, variant],
  );

  const modelDisplayNames = useMemo(
    () => selectableModels.map((m) => getModelPrettyName(m, variant)),
    [selectableModels, variant],
  );

  const modelEffortLevelsByDisplayName = useMemo(
    () =>
      Object.fromEntries(
        selectableModels.map((model) => [
          getModelPrettyName(model, variant),
          model.supportedEffortLevels,
        ]),
      ),
    [selectableModels, variant],
  );

  // Background model-capability discovery (e.g. Cursor per-model effort levels)
  // runs after the initial fast model list returns; refetch to pick up the
  // enriched metadata when the main process signals it's ready.
  useEffect(() => {
    if (skipDiscovery) return;
    const off = appEvents.providers.onModelsUpdated(({ providerId }) => {
      if (providerId === activeProviderId) refetchModels();
    });
    return () => {
      off();
    };
  }, [activeProviderId, refetchModels, skipDiscovery]);

  return { providerModels, isLoadingModels, isFetchingModels, modelsError, refetchModels,
    selectableModels, modelDisplayNames, modelEffortLevelsByDisplayName };
}
