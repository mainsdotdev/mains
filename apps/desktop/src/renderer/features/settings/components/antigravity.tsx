import { Button, CopyButton, Text } from "@/components/ui";
import { useGetProviderAccountInfoQuery, useGetProviderRateLimitsQuery } from "@/lib/redux/api/providersApi";
import { getProviderVariant } from "@/lib/provider-variants";
import type { AntigravityAdapterConfig } from "../../../../shared/adapter.types";
import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  ProviderUsageSection,
  useProviderSettings,
} from "./provider-settings-shared";
import { SettingsRow } from "./settings-layout";
import { buildAntigravityUsageRows } from "../lib/antigravity-usage";

const { providerId, label, authLoginCommand } = getProviderVariant("antigravity");

export default function AntigravitySettings() {
  const { provider, isLoading, error } =
    useProviderSettings<AntigravityAdapterConfig>(providerId);
  const account = useGetProviderAccountInfoQuery(providerId);
  const cli = account.currentData?.cli;
  const signedIn = account.currentData?.account?.type === "antigravity";
  const accountUnavailable = account.isError || !!cli?.outdated;
  const loginCommand = cli?.authLoginCommand ?? authLoginCommand;
  const usage = useGetProviderRateLimitsQuery(providerId, {
    skip: !signedIn || accountUnavailable,
    pollingInterval: 60_000,
    skipPollingIfUnfocused: true,
    refetchOnMountOrArgChange: 30,
  });

  return (
    <ProviderSettingsLayout
      title={label}
      provider={provider}
      isLoading={isLoading}
      error={error}
    >
      <ProviderAccountSection
        providerId={providerId}
        isLoading={account.isLoading}
        isUnavailable={accountUnavailable}
        signedIn={signedIn ? {
          title: "Signed in",
          description: "Using the account configured in Antigravity CLI.",
        } : null}
        notSignedInDescription="Run the sign-in command in your terminal, then recheck."
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!signedIn && !accountUnavailable && (
              <div className="flex min-w-0 items-center gap-2 rounded-xl glass-input py-1 pr-1 pl-3">
                <Text as="code" size="s" className="min-w-0 truncate select-all font-mono" title={loginCommand}>
                  {loginCommand}
                </Text>
                <CopyButton text={loginCommand} tooltip="Copy command" />
              </div>
            )}
            <Button variant="secondary" isLoading={account.isFetching} onClick={() => void account.refetch()}>
              Recheck
            </Button>
          </div>
        }
      />
      <ProviderCliSection providerId={providerId} cliName="Antigravity CLI" shortName={label} cli={cli}>
        {cli?.outdated && (
          <SettingsRow title="Update required" description={`Install Antigravity CLI ${cli.minimumVersion} or later to start a chat.`}>
            {null}
          </SettingsRow>
        )}
      </ProviderCliSection>
      {signedIn && !accountUnavailable && (
        <ProviderUsageSection
          isLoading={usage.isLoading}
          rows={buildAntigravityUsageRows(usage.currentData)}
          readout="percentLeft"
          notice={usage.isError ? "Couldn’t refresh Antigravity quota." : undefined}
        />
      )}
    </ProviderSettingsLayout>
  );
}
