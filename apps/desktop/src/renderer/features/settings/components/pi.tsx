import { getProviderVariant } from "@/lib/provider-variants";
import { useGetProviderAccountInfoQuery } from "@/lib/redux/api/providersApi";
import type { PiAdapterConfig } from "../../../../shared/adapter.types";
import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  useProviderSettings,
} from "./provider-settings-shared";

const { providerId, label } = getProviderVariant("pi");

export default function PiSettings() {
  const { provider, isLoading, error } = useProviderSettings<PiAdapterConfig>(providerId);
  const { currentData, isLoading: checking } = useGetProviderAccountInfoQuery(providerId);
  const account = currentData?.account;

  return (
    <ProviderSettingsLayout title={label} provider={provider} isLoading={isLoading} error={error}>
      <ProviderAccountSection
        providerId={providerId}
        isLoading={checking}
        signedIn={account?.type === "pi" ? {
          title: account.providers.join(", "),
          description: "Models configured in Pi",
          plan: label,
        } : null}
        notSignedInDescription="Open Pi and run /login, or configure a local model in ~/.pi/agent/models.json."
      />
      <ProviderCliSection providerId={providerId} cliName="Pi CLI" shortName={label} cli={currentData?.cli} />
    </ProviderSettingsLayout>
  );
}
