import { codexPermissionValue, codexPermissionPatch, codexPermissionBlockReason } from "@mains/contracts/codex-permissions";
import { codexPermissionOptions } from "@/lib/codex-permission-options";
import { useEffect, useState } from "react";
import { appEvents } from "@/lib/transport";
import { getTransport } from "@/lib/transport/registry";
import { Alert, Button, FullAccessConfirmationModal, Select, Text, Toggle, toast } from "@/components/ui";
import {
  SettingsSection,
  SettingsRow,
  SettingsDivider,
} from "./settings-layout";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import {
  useGetProviderRateLimitsQuery,
  useGetCodexResetCreditDetailsQuery,
  useGetProviderAccountInfoQuery,
  useConsumeProviderRateLimitResetCreditMutation,
  useGetProviderRealtimeVoicesQuery,
  useSelectProviderRealtimeVoiceMutation,
  useGetCodexPermissionsQuery,
  useGetCodexMemorySettingsQuery,
  useSetCodexMemorySettingMutation,
  useResetCodexMemoriesMutation,
} from "@/lib/redux/api";
import { providersApi } from "@/lib/redux/api/providersApi";
import { useAppDispatch } from "@/lib/redux/hooks";
import type { ConsumeRateLimitResetCreditParams, RateLimitInfo } from "../../../../shared/adapter.types";
import { StructuredOutputsModal } from "./structured-outputs-modal";
import { HomeCardSettings } from "./home-card-settings";
import { CodexVoiceSettings } from "./codex-voice-settings";
import { CodexHooksSettings } from "./codex-hooks-settings";
import { CodexConnectionSettings } from "./codex-connection-settings";
import type { CodexAdapterConfig } from "../../../../shared/adapter.types";
import type { CodexMemorySetting } from "../../../../shared/adapter.types";

type CodexApprovalMode = NonNullable<CodexAdapterConfig["approvalMode"]>;
import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  ProviderUsageSection,
  selectedSchemaLabel,
  useProviderSettings,
  type ProviderUsageRow,
} from "./provider-settings-shared";
import { PROVIDER_IDS } from "../../../../shared/provider-ids";
import { getProviderVariant } from "@/lib/provider-variants";
import { extractErrorMessage } from "@/lib/extract-error-message";
import {
  buildCodexResetCreditSummary,
  buildCodexUsageRows,
  mergeCodexRateLimitUpdate,
} from "../lib/codex-usage";

const APPROVAL_OPTIONS: Array<{
  value: CodexApprovalMode;
  label: string;
  description: string;
}> = [
  {
    value: "on-request",
    label: "On Request",
    description: "Ask when escalation is requested",
  },
  {
    value: "untrusted",
    label: "Untrusted",
    description: "Always ask before taking action",
  },
  {
    value: "never",
    label: "Never",
    description: "Run without asking for approval",
  },
];

function CodexMemorySection({ providerEnabled }: { providerEnabled: boolean }) {
  const settings = useGetCodexMemorySettingsQuery(PROVIDER_IDS.codex, {
    skip: !providerEnabled,
  });
  const [setSetting, { isLoading: isUpdating }] =
    useSetCodexMemorySettingMutation();
  const [resetMemories, { isLoading: isResetting }] =
    useResetCodexMemoriesMutation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const memory = settings.data;
  const busy = isUpdating || settings.isFetching;
  const canEdit = providerEnabled && memory?.supported === true;

  const update = async (setting: CodexMemorySetting, enabled: boolean) => {
    try {
      await setSetting({ providerId: PROVIDER_IDS.codex, setting, enabled }).unwrap();
      toast.success("Memory preference saved.");
    } catch (error) {
      toast.error(extractErrorMessage(error, "Could not save memory preference"));
    }
  };

  const deleteMemories = async () => {
    try {
      await resetMemories(PROVIDER_IDS.codex).unwrap();
      setConfirmDelete(false);
      toast.success("Saved memories cleared.");
    } catch (error) {
      toast.error(extractErrorMessage(error, "Could not clear saved memories"));
    }
  };

  return (
    <SettingsSection
      {...SETTINGS_SEARCH.codex.memory}
      titleActions={<Text as="span" size="xs" tone="subtle" className="self-end">Local</Text>}
    >
      {!providerEnabled ? (
        <div className="py-4">
          <Text tone="subtle">Turn on Codex to manage its saved memories.</Text>
        </div>
      ) : settings.isLoading ? (
        <div className="py-4">
          <Text tone="subtle">Loading memory preferences…</Text>
        </div>
      ) : settings.error ? (
        <div className="flex items-center justify-between gap-4 py-4">
          <Text tone="subtle">{extractErrorMessage(settings.error, "Could not load memory preferences")}</Text>
          <Button variant="secondary" onClick={() => { void settings.refetch(); }}>
            Retry
          </Button>
        </div>
      ) : !memory?.supported ? (
        <div className="py-4">
          <Text tone="subtle">This Codex version cannot manage memory preferences here.</Text>
        </div>
      ) : (
        <>
          <SettingsRow
            title="Use saved memories"
            description="Save useful details from your chats for Codex to use in future conversations"
          >
            {memory.memoriesEnabled === null ? (
              <div className="flex flex-wrap items-center gap-2">
                <Text as="span" size="xs" tone="subtle">Not reported by Codex</Text>
                <Button variant="secondary" disabled={busy} onClick={() => { void update("memoriesEnabled", true); }}>
                  Enable
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => { void update("memoriesEnabled", false); }}>
                  Disable
                </Button>
              </div>
            ) : (
              <Toggle
                enabled={memory.memoriesEnabled}
                aria-label="Use saved memories"
                disabled={busy}
                onChange={(enabled) => { void update("memoriesEnabled", enabled); }}
              />
            )}
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            title="Include chats that use tools"
            description="Let Codex remember details from chats that used MCP tools or web search"
          >
            {memory.allowToolAssistedChats === null ? (
              <div className="flex flex-wrap items-center gap-2">
                <Text as="span" size="xs" tone="subtle">Using Codex default</Text>
                <Button
                  variant="secondary"
                  disabled={busy || !memory.memoriesEnabled}
                  onClick={() => { void update("allowToolAssistedChats", true); }}
                >
                  Allow
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy || !memory.memoriesEnabled}
                  onClick={() => { void update("allowToolAssistedChats", false); }}
                >
                  Block
                </Button>
              </div>
            ) : (
              <Toggle
                enabled={memory.allowToolAssistedChats}
                aria-label="Include chats that use tools"
                disabled={busy || !memory.memoriesEnabled}
                onChange={(enabled) => { void update("allowToolAssistedChats", enabled); }}
              />
            )}
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            title="Clear saved memories"
            description="Remove every memory Codex has stored on this device"
          >
            <Button
              variant="danger"
              disabled={!canEdit || isResetting}
              onClick={() => setConfirmDelete(true)}
            >
              Clear
            </Button>
          </SettingsRow>
        </>
      )}
      <Alert
        isOpen={confirmDelete}
        title="Clear saved memories?"
        description="Codex will forget the memories saved on this device. You can't undo this."
        primaryButtonText="Clear memories"
        primaryButtonVariant="danger"
        secondaryButtonText="Cancel"
        onPrimary={() => { void deleteMemories(); }}
        onSecondary={() => setConfirmDelete(false)}
        isPrimaryLoading={isResetting}
      />
    </SettingsSection>
  );
}

export default function CodexSettings() {
  const { provider, isLoading, error, config, updateConfig, updating } =
    useProviderSettings<CodexAdapterConfig>(PROVIDER_IDS.codex);
  const permissions = useGetCodexPermissionsQuery({ id: PROVIDER_IDS.codex }, { skip: !provider?.isEnabled, refetchOnMountOrArgChange: true });
  const permissionValue = codexPermissionValue(config);
  const permissionOptions = codexPermissionOptions(permissions.currentData, !!permissions.error, permissionValue);
  const allowedPermissions = permissionOptions.filter((option) => !option.disabledReason);
  const approvalOptions = APPROVAL_OPTIONS.filter((option) => !permissions.currentData?.allowedApprovalPolicies || permissions.currentData.allowedApprovalPolicies.includes(option.value));
  const [pendingPermission, setPendingPermission] = useState("danger-full-access");
  const voices = useGetProviderRealtimeVoicesQuery(PROVIDER_IDS.codex, {
    skip: !provider?.isEnabled,
    refetchOnMountOrArgChange: true,
  });
  const [selectVoice, { isLoading: selectingVoice }] = useSelectProviderRealtimeVoiceMutation();
  const saveVoice = async (voice: string): Promise<boolean> => {
    if (!provider?.isEnabled || selectingVoice) return false;
    const transport = getTransport();
    try {
      await selectVoice({ id: PROVIDER_IDS.codex, voice }).unwrap();
      return transport === getTransport();
    } catch (error) {
      if (transport === getTransport()) toast.error(extractErrorMessage(error, "Could not save the Codex voice."));
      return false;
    }
  };
  const { data: rateLimits, isLoading: isLoadingRateLimits, fulfilledTimeStamp: usageReadAt } =
    useGetProviderRateLimitsQuery(PROVIDER_IDS.codex, {
      pollingInterval: 60000,
      skipPollingIfUnfocused: true,
    });
  const summary = rateLimits?.rateLimitResetCredits;
  const creditDetails = useGetCodexResetCreditDetailsQuery({
    accountId: rateLimits?.accountId,
    availableCount: summary?.availableCount ?? 0,
  }, {
    skip: !summary?.detailsSkipped || summary.availableCount <= 0,
    refetchOnFocus: false,
  });

  // Codex streams `account/rateLimits/updated` while a run is active; patch the
  // query cache so this panel reflects the fresh snapshot instead of waiting
  // for the 60s poll.
  const dispatch = useAppDispatch();
  useEffect(() => {
    const off = appEvents.providers.onRateLimitsUpdated(
      ({ providerId, rateLimits: next }) => {
        if (providerId !== PROVIDER_IDS.codex || !next) return;
        dispatch(
          providersApi.util.updateQueryData(
            "getProviderRateLimits",
            PROVIDER_IDS.codex,
            (current) =>
              mergeCodexRateLimitUpdate(current, next as RateLimitInfo),
          ),
        );
      },
    );
    return () => {
      off();
    };
  }, [dispatch]);
  const { data: accountInfo, isLoading: isLoadingAccount } =
    useGetProviderAccountInfoQuery(PROVIDER_IDS.codex);
  const cli = accountInfo?.cli;

  const [isStructuredOutputsModalOpen, setIsStructuredOutputsModalOpen] =
    useState(false);
  const [isFullAccessConfirmationOpen, setIsFullAccessConfirmationOpen] =
    useState(false);
  const [resetAttempt, setResetAttempt] = useState<{
    transport: ReturnType<typeof getTransport>;
    accountId?: string;
    params: ConsumeRateLimitResetCreditParams;
    retrying?: boolean;
  } | null>(null);
  const [consumeResetCredit, { isLoading: isConsumingResetCredit }] =
    useConsumeProviderRateLimitResetCreditMutation();

  const approvalMode = config.approvalMode ?? "on-request";
  const permissionDescription = permissions.error ? "Could not load Codex permissions. Reopen settings to retry."
    : permissions.currentData ? codexPermissionBlockReason(permissions.currentData, permissionValue) ?? "Choose a sandbox mode or a named Codex permission profile"
    : "Loading Codex permissions…";
  const networkAccessEnabled = config.networkAccessEnabled ?? true;
  const skipGitRepoCheck = config.skipGitRepoCheck ?? false;

  const selectedSchemaName = selectedSchemaLabel(config);

  const account = accountInfo?.account;

  const usageRows: ProviderUsageRow[] = buildCodexUsageRows(rateLimits);
  const details = summary?.detailsSkipped ? creditDetails.currentData : summary;
  const availableResetCredit = details?.credits?.find(
    (credit) => credit.status === "available" && credit.id,
  );
  // An expired credit can be replaced without changing the available count.
  // Do not present its cached ID as eligible, even between two summary polls.
  const expiredDetails = (at: number) => details?.credits?.some(
    (credit) => credit.status === "available" && credit.expiresAt !== undefined && credit.expiresAt * 1000 <= at,
  );
  // A missing list means count-only support. An explicit empty list means
  // the detailed lookup found no available credit despite a positive count.
  const needsCreditRefresh = summary && summary.availableCount > 0 && !creditDetails.isFetching &&
    (!details || (summary.detailsSkipped && creditDetails.isError) ||
      (details.credits !== undefined && !availableResetCredit) || expiredDetails(usageReadAt ?? 0));
  const resetCredits = summary && (needsCreditRefresh || creditDetails.isFetching)
    ? { availableCount: summary.availableCount } : details;
  const refreshCredits = () => dispatch(providersApi.util.invalidateTags([{ type: "ProviderRateLimits", id: PROVIDER_IDS.codex }]));
  const resetCreditSummary = buildCodexResetCreditSummary({ rateLimitResetCredits: resetCredits ?? undefined });
  const coreUsage = rateLimits?.rateLimitsByLimitId?.codex ?? rateLimits;
  const canResetUsage = [coreUsage?.primary, coreUsage?.secondary].some(
    (window) => window !== undefined && window.usedPercent >= 90,
  );
  const canUseResetCredit =
    (resetCredits?.availableCount ?? 0) > 0 && canResetUsage && !creditDetails.isFetching && !needsCreditRefresh;

  const openResetConfirmation = () => {
    if (!canUseResetCredit) return;
    if (expiredDetails(Date.now())) {
      refreshCredits();
      return;
    }
    setResetAttempt({
      transport: getTransport(),
      accountId: rateLimits?.accountId,
      params: {
        idempotencyKey: globalThis.crypto.randomUUID(),
        ...(availableResetCredit?.id ? { creditId: availableResetCredit.id } : {}),
      },
    });
  };

  const confirmReset = async () => {
    if (!resetAttempt || isConsumingResetCredit) return;
    if (getTransport() !== resetAttempt.transport || resetAttempt.accountId !== rateLimits?.accountId) {
      setResetAttempt(null);
      toast.error("The Codex account or connection changed. Check usage before trying again.");
      return;
    }
    // Usage can change while the confirmation is open. After an uncertain
    // response the original key and credit must still be used to reconcile it.
    if (!resetAttempt.retrying && (!canUseResetCredit || expiredDetails(Date.now()) ||
      resetAttempt.params.creditId !== availableResetCredit?.id)) {
      setResetAttempt(null);
      refreshCredits();
      toast.error("Codex usage changed. Check the refreshed credits before trying again.");
      return;
    }
    try {
      const outcome = await consumeResetCredit({
        providerId: PROVIDER_IDS.codex,
        params: resetAttempt.params,
      }).unwrap();

      setResetAttempt(null);
      if (getTransport() !== resetAttempt.transport) return;
      if (outcome === "reset") {
        toast.success("Codex usage limit reset.");
      } else if (outcome === "alreadyRedeemed") {
        toast.success("This reset was already applied.");
      } else if (outcome === "noCredit") {
        toast.error("No reset credit is available.");
      } else {
        toast.error("No eligible usage limit can be reset yet.");
      }
    } catch (err: unknown) {
      if (getTransport() !== resetAttempt.transport) {
        setResetAttempt(null);
        return;
      }
      // Keep the dialog and idempotency key alive: retrying an uncertain call
      // must not create a second redemption attempt.
      setResetAttempt((current) => current === resetAttempt ? { ...current, retrying: true } : current);
      toast.error(extractErrorMessage(err, "Failed to use reset credit"));
    }
  };

  return (
    <ProviderSettingsLayout
      title={getProviderVariant("codex").label}
      provider={provider}
      isLoading={isLoading}
      error={error}
      className="pb-16"
    >
      {/* Account info */}
      <ProviderAccountSection
        providerId={PROVIDER_IDS.codex}
        isLoading={isLoadingAccount}
        signedIn={
          account?.type === "chatgpt"
            ? {
                title: account.email ?? "ChatGPT account",
                description: account.workspaceName || account.type,
                plan:
                  account.planType.charAt(0).toUpperCase() +
                  account.planType.slice(1),
              }
            : account?.type === "amazonBedrock"
              ? {
                  title: "Amazon Bedrock",
                  description: account.type,
                  plan: account.usesCodexManagedCredentials
                    ? "Managed credentials"
                    : "AWS credentials",
                }
              : account?.type === "gcp"
                ? {
                    title: "Google Cloud",
                    description: account.type,
                    plan: "Google Cloud credentials",
                  }
                : null
        }
        isApiKey={account?.type === "apiKey"}
        notSignedInDescription="Sign in to Codex to view account details"
      />

      {/* CLI version + self-update — `codex --version` / `codex update` */}
      <ProviderCliSection
        providerId={PROVIDER_IDS.codex}
        cliName="Codex CLI"
        shortName={getProviderVariant("codex").label}
        cli={cli}
        buttonVariant="secondary"
      >
        {cli?.compatibility === "unsupported" && (
          <SettingsRow
            title="Update required"
            description={`Mains requires Codex CLI ${cli.minimumVersion ?? "0.153.0"} or newer.`}
          >
            <Text as="span" size="xs" tone="danger" weight="medium">
              Unsupported
            </Text>
          </SettingsRow>
        )}
        {cli?.compatibility === "newer" && (
          <SettingsRow
            title="Newer CLI detected"
            description={`This CLI is newer than the tested app-server contract (${cli.testedProtocolVersion ?? "unknown"}). Forward-compatible mode is active.`}
          >
            <Text as="span" size="xs" tone="warning" weight="medium">
              Untested
            </Text>
          </SettingsRow>
        )}
      </ProviderCliSection>

      {/* Rate limits */}
      <ProviderUsageSection
        isLoading={isLoadingRateLimits}
        rows={usageRows}
        readout="percentLeft"
        summary={resetCreditSummary}
        summaryAction={
          needsCreditRefresh ? (
            <Button
              variant="secondary"
              tooltip="Couldn’t verify the available credits. Refresh usage and try again."
              onClick={refreshCredits}
            >
              Refresh credits
            </Button>
          ) : (resetCredits?.availableCount ?? 0) > 0 ? (
            <Button
              variant="secondary"
              onClick={openResetConfirmation}
              disabled={!canUseResetCredit}
              tooltip={
                creditDetails.isFetching ? "Loading reset credits…" : canUseResetCredit
                  ? "Spend one earned reset credit"
                  : "A five-hour or weekly limit can be reset at 10% remaining"
              }
            >
              Use reset
            </Button>
          ) : undefined
        }
        notice={
          rateLimits?.ordinaryUsageAllowed === false
            ? "Advanced usage is temporarily unavailable for this account."
            : undefined
        }
      />

      <CodexVoiceSettings
        config={config}
        catalog={voices.data}
        loading={voices.isFetching}
        error={voices.error}
        updating={updating || selectingVoice}
        onUpdate={updateConfig}
        onSelectVoice={saveVoice}
        onRetry={() => { void voices.refetch(); }}
      />

      <HomeCardSettings providerId={PROVIDER_IDS.codex} providerEnabled={provider?.isEnabled === true} />

      <CodexMemorySection providerEnabled={provider?.isEnabled === true} />

      <CodexHooksSettings providerEnabled={provider?.isEnabled === true} />

      <SettingsSection title="Configuration">
        <SettingsRow
          {...SETTINGS_SEARCH.codex.followUpSuggestions}
          description="Suggest a draft after a reply in the desktop app. Each suggestion uses one additional Codex request."
        >
          <Toggle
            aria-label="Follow-up suggestions"
            enabled={config.followUpSuggestions !== false}
            disabled={!provider?.isEnabled || updating}
            onChange={(enabled) => { void updateConfig({ followUpSuggestions: enabled }); }}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.codex.approvalPolicy}
          description="Choose when Codex asks for approval"
        >
          <Select
            value={approvalMode}
            aria-label="Approval policy"
            options={approvalOptions}
            disabled={!permissions.currentData || !!permissions.error || updating}
            onChange={(value) => {
              updateConfig({ approvalMode: value });
              const label =
                APPROVAL_OPTIONS.find((o) => o.value === value)?.label ?? value;
              toast.success(`Approval: ${label}`);
            }}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.codex.permissions}
          description={permissionDescription}
        >
          <Select
            value={permissionValue}
            aria-label="Codex permissions"
            options={allowedPermissions}
            disabled={!permissions.currentData || !!permissions.error || updating}
            onOpenChange={(open) => { if (open) void permissions.refetch(); }}
            onChange={(value) => {
              if (value === "danger-full-access" || value === "profile::danger-full-access") {
                setPendingPermission(value);
                setIsFullAccessConfirmationOpen(true);
                return;
              }
              updateConfig(codexPermissionPatch(value));
              const label =
                allowedPermissions.find((o) => o.value === value)?.label ?? value;
              toast.success(`Permissions: ${label}`);
            }}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.codex.networkAccess}
          description={config.permissionProfile ? "Network access is controlled by the selected permission profile" : "Allow network access within workspace-write sandbox mode"}
        >
          {config.permissionProfile ? <Text size="s">Defined by profile</Text> : <Toggle
            enabled={networkAccessEnabled}
            aria-label="Allow network access"
            onChange={(enabled) => {
              updateConfig({ networkAccessEnabled: enabled });
              toast.success(
                enabled ? "Network access enabled" : "Network access disabled",
              );
            }}
          />}
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.codex.webSearch}
          description="Allow Codex to search the web during new responses"
        >
          <Toggle
            enabled={config.webSearchMode !== "disabled"}
            disabled={updating}
            aria-label="Allow web search"
            onChange={async (enabled) => {
              const transport = getTransport();
              const saved = await updateConfig({ webSearchMode: enabled ? "live" : "disabled" });
              if (saved && transport === getTransport()) toast.success("Web search preference saved");
            }}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.codex.skipGitCheck}
          description="Allow running in non-git directories"
        >
          <Toggle
            enabled={skipGitRepoCheck}
            aria-label="Skip Git repository check"
            onChange={(enabled) => {
              updateConfig({ skipGitRepoCheck: enabled });
              toast.success(
                enabled ? "Git check skipped" : "Git check required",
              );
            }}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.codex.structuredOutput}
          description="Define JSON Schemas to constrain the agent's output format"
        >
          <div className="flex items-center gap-3">
            <Text as="span" tone="subtle">
              {selectedSchemaName}
            </Text>
            <Button
              variant="secondary"
              onClick={() => setIsStructuredOutputsModalOpen(true)}
            >
              Edit
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>

      <CodexConnectionSettings providerEnabled={provider?.isEnabled === true} />

      <StructuredOutputsModal
        isOpen={isStructuredOutputsModalOpen}
        onClose={() => setIsStructuredOutputsModalOpen(false)}
        providerId={PROVIDER_IDS.codex}
      />

      <FullAccessConfirmationModal
        isOpen={isFullAccessConfirmationOpen}
        onCancel={() => setIsFullAccessConfirmationOpen(false)}
        onConfirm={() => {
          setIsFullAccessConfirmationOpen(false);
          if (!allowedPermissions.some((option) => option.value === pendingPermission)) return;
          updateConfig(codexPermissionPatch(pendingPermission));
          toast.success("Permissions: Full Access");
        }}
      />

      <Alert
        isOpen={resetAttempt !== null}
        title="Use a reset credit?"
        description="This spends one earned credit to reset an eligible Codex usage window. The credit cannot be restored."
        primaryButtonText="Use reset"
        secondaryButtonText="Cancel"
        onPrimary={confirmReset}
        onSecondary={() => setResetAttempt(null)}
        isPrimaryLoading={isConsumingResetCredit}
      />
    </ProviderSettingsLayout>
  );
}
