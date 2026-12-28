import { Text } from "@/components/ui";
import { SettingsRow } from "./settings-layout";
import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  ProviderUsageSection,
  buildProviderUsageRows,
  useProviderSettings,
} from "./provider-settings-shared";
import type { CursorAdapterConfig } from "../../../../shared/adapter.types";
import { PROVIDER_IDS } from "../../../../shared/provider-ids";
import { getProviderVariant } from "@/lib/provider-variants";
import { useGetProviderAccountInfoQuery, useGetProviderRateLimitsQuery } from "@/lib/redux/api/providersApi";

export default function CursorSettings() {
  const { provider, isLoading, error } =
    useProviderSettings<CursorAdapterConfig>(PROVIDER_IDS.cursor);

  const { data: accountInfo, isLoading: isLoadingAccount } =
    useGetProviderAccountInfoQuery(PROVIDER_IDS.cursor);
  const account = accountInfo?.account;
  const cli = accountInfo?.cli;
  const usage = useGetProviderRateLimitsQuery(PROVIDER_IDS.cursor, {
    skip: !provider?.isEnabled || isLoadingAccount,
    refetchOnMountOrArgChange: 30,
    pollingInterval: 60_000,
    skipPollingIfUnfocused: true,
  });

  return (
    <ProviderSettingsLayout
      title={getProviderVariant("cursor").label}
      provider={provider}
      isLoading={isLoading}
      error={error}
    >
      {/* Account info — from `agent about` */}
      <ProviderAccountSection
        providerId={PROVIDER_IDS.cursor}
        isLoading={isLoadingAccount}
        signedIn={
          account?.type === "cursor"
            ? {
                title: account.email,
                description: "Signed in",
                plan: account.planType || "Cursor",
              }
            : null
        }
        notSignedInDescription="Run `agent login` in your terminal to authenticate"
      />

      {/* CLI version + self-update — `agent about` / `agent update` */}
      <ProviderCliSection
        providerId={PROVIDER_IDS.cursor}
        cliName="Cursor Agent CLI"
        shortName={getProviderVariant("cursor").label}
        cli={cli}
      >
        {cli?.outdated && (
          <SettingsRow
            title="Update recommended"
            description="This CLI is too old for model effort controls. Update to enable them."
          >
            <Text as="span" size="xs" tone="warning">
              Outdated
            </Text>
          </SettingsRow>
        )}
      </ProviderCliSection>
      {provider?.isEnabled && !isLoadingAccount && (
        <ProviderUsageSection
          isLoading={usage.isLoading}
          rows={buildProviderUsageRows(usage.currentData)}
          readout="percentLeft"
          notice={usage.isError ? "Couldn’t load Cursor usage limits." : undefined}
        />
      )}
    </ProviderSettingsLayout>
  );
}
