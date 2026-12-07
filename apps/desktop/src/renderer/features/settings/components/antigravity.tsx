import { Button, CopyButton, Select, Text } from "@/components/ui";
import { useGetProviderAccountInfoQuery } from "@/lib/redux/api/providersApi";
import { ANTIGRAVITY_MODES } from "@/lib/provider-modes";
import { getProviderVariant } from "@/lib/provider-variants";
import { DEFAULT_ANTIGRAVITY_PERMISSION_MODE } from "@mains/contracts/run-settings";
import type { AntigravityAdapterConfig } from "../../../../shared/adapter.types";
import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  useProviderSettings,
} from "./provider-settings-shared";
import { SettingsRow, SettingsSection } from "./settings-layout";
import { SETTINGS_SEARCH } from "../lib/settings-search";

const { providerId, label, authLoginCommand } = getProviderVariant("antigravity");

export default function AntigravitySettings() {
  const { provider, isLoading, error, updating, config, updateConfig } =
    useProviderSettings<AntigravityAdapterConfig>(providerId);
  const account = useGetProviderAccountInfoQuery(providerId);
  const cli = account.currentData?.cli;
  const signedIn = account.currentData?.account?.type === "antigravity";
  const accountUnavailable = account.isError || !!cli?.outdated;
  const loginCommand = cli?.authLoginCommand ?? authLoginCommand;
  const availableModes = ANTIGRAVITY_MODES.filter(({ value }) =>
    !accountUnavailable && account.currentData?.antigravityPermissionModes?.includes(value),
  );
  const preferredMode = config.mode ?? DEFAULT_ANTIGRAVITY_PERMISSION_MODE;
  const usesAskFallback = preferredMode === "auto" &&
    !availableModes.some(({ value }) => value === "auto") &&
    availableModes.some(({ value }) => value === "default");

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
                <CopyButton text={loginCommand} tooltip="Copy sign-in command" />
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
      <SettingsSection title="Configuration">
        <SettingsRow
          {...SETTINGS_SEARCH.antigravity.permissions}
          description={usesAskFallback ? "Auto is unavailable on this computer. New chats use Ask." : "Used for new Antigravity chats."}
        >
          <Select
            aria-label="Default Antigravity permission mode"
            value={usesAskFallback ? "default" : preferredMode}
            options={availableModes}
            disabled={updating || availableModes.length === 0}
            placeholder={account.isFetching ? "Checking permissions…" : availableModes.length ? "Select a mode" : "Permissions unavailable"}
            onChange={(mode) => void updateConfig({ mode })}
          />
        </SettingsRow>
      </SettingsSection>
    </ProviderSettingsLayout>
  );
}
