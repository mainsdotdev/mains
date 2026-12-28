import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  ProviderUsageSection,
  buildProviderUsageRows,
  useProviderSettings,
} from "./provider-settings-shared";
import type { OpenCodeAdapterConfig } from "../../../../shared/adapter.types";
import { PROVIDER_IDS } from "../../../../shared/provider-ids";
import { getProviderVariant } from "@/lib/provider-variants";
import { useGetProviderAccountInfoQuery, useGetProviderRateLimitsQuery } from "@/lib/redux/api/providersApi";

export default function OpenCodeSettings() {
  const { provider, isLoading, error } =
    useProviderSettings<OpenCodeAdapterConfig>(PROVIDER_IDS.opencode);
  const { data: accountInfo, isLoading: isLoadingAccount } =
    useGetProviderAccountInfoQuery(PROVIDER_IDS.opencode);
  const cli = accountInfo?.cli;
  const account = accountInfo?.account;
  const usage = useGetProviderRateLimitsQuery(PROVIDER_IDS.opencode, {
    skip: !provider?.isEnabled || isLoadingAccount,
    refetchOnMountOrArgChange: 30,
    pollingInterval: 60_000,
    skipPollingIfUnfocused: true,
  });

  return (
    <ProviderSettingsLayout
      title={getProviderVariant("opencode").label}
      provider={provider}
      isLoading={isLoading}
      error={error}
    >
      <ProviderAccountSection
        providerId={PROVIDER_IDS.opencode}
        isLoading={isLoadingAccount}
        signedIn={
          account?.type === "opencode"
            ? {
                title: account.providers.join(", "),
                description: "Signed in",
                plan: "OpenCode",
              }
            : null
        }
        notSignedInDescription="Run `opencode auth login` and connect a model provider."
      />
      <ProviderCliSection
        providerId={PROVIDER_IDS.opencode}
        cliName="OpenCode"
        shortName={getProviderVariant("opencode").label}
        cli={cli}
      />
      {provider?.isEnabled && !isLoadingAccount && (
        <ProviderUsageSection
          title="OpenCode Go usage"
          emptyMessage={usage.isError ? "No usage data available" : "Connect an API key with an active OpenCode Go subscription to see usage."}
          isLoading={usage.isLoading}
          rows={buildProviderUsageRows(usage.currentData)}
          readout="percentLeft"
          notice={usage.isError ? "Couldn’t load OpenCode Go usage limits." : undefined}
        />
      )}
    </ProviderSettingsLayout>
  );
}
