import { useState, type ReactNode } from "react";
import { AsciiSpinner, Button, CopyButton, Text, Toggle, UsageTicks, toast } from "@/components/ui";
import { useAgentSpaces } from "@/features/onboarding/hooks/use-agent-spaces";
import {
  SettingsPageShell,
  SettingsSection,
  SettingsRow,
  SettingsDivider,
} from "./settings-layout";
import {
  useDetectInstalledClisQuery,
  useGetProviderAccountInfoQuery,
  useGetProviderByIdQuery,
  useUpdateProviderMutation,
  useUpdateProviderCliMutation,
} from "@/lib/redux/api";
import type { AccountInfo } from "@/lib/redux/api/providersApi";
import { getProviderVariantById, type ProviderVariant, type ProviderVariantDescriptor } from "@/lib/provider-variants";
import { extractErrorMessage } from "@/lib/extract-error-message";
import type { RateLimitInfo, TextGenerationConfig } from "../../../../shared/adapter.types";
import { TextGenerationSection } from "./text-generation-section";

type ProviderData = ReturnType<typeof useGetProviderByIdQuery>["data"];

export function useProviderSettings<TConfig extends object = Record<string, unknown>>(
  providerId: string,
) {
  const {
    data: provider,
    isLoading,
    error,
  } = useGetProviderByIdQuery(providerId);
  // A save replaces the whole config. Every section on the page shares this
  // state, so none can write an older copy over a save still in progress.
  const [updateProvider, { isLoading: updating }] = useUpdateProviderMutation({ fixedCacheKey: `provider-settings:${providerId}` });
  const config = (provider?.config ?? {}) as TConfig;

  const updateConfig = async (patch: Partial<TConfig>) => {
    if (!provider || updating) return false;
    try {
      await updateProvider({
        id: providerId,
        payload: { config: { ...config, ...patch } },
      }).unwrap();
      return true;
    } catch (err: any) {
      toast.error(extractErrorMessage(err, "Failed to update setting"));
      return false;
    }
  };

  return {
    provider,
    isLoading,
    error,
    updating,
    config,
    updateConfig,
  };
}

/**
 * Whether this backend has the provider's CLI, from the same probe onboarding
 * uses. `installed` stays undefined until the probe answers (or if it fails),
 * so callers keep their ordinary UI rather than claiming the CLI is missing.
 * `recheck` re-probes and re-reads the account, which reports the version.
 */
export function useProviderCliInstallation(providerId: string) {
  const variant = getProviderVariantById(providerId);
  const detected = useDetectInstalledClisQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const account = useGetProviderAccountInfoQuery(providerId);
  return {
    installed: !detected.isError && variant && variant.variant !== "history" ? detected.data?.[variant.variant] : undefined,
    detectionFailed: detected.isError,
    installCommand: variant?.installCommand ?? null,
    setupGuideUrl: variant?.setupGuideUrl,
    label: variant?.label,
    isChecking: detected.isFetching || account.isFetching,
    recheck: () => {
      void detected.refetch();
      void account.refetch();
    },
  };
}

/**
 * CLI version + self-update section shared by every provider page.
 * Owns the update mutation and result message; per-provider bits come in as
 * props. Extra provider-specific rows (e.g. Cursor's outdated notice) render
 * below the update row via `children`. A missing CLI replaces all of that with
 * how to install it (or, for a bundled runtime, how to restore it).
 */
export function ProviderCliSection({
  providerId,
  cliName,
  shortName,
  cli,
  buttonVariant = "secondary",
  children,
}: {
  providerId: string;
  /** Row title, e.g. "Claude Code CLI". */
  cliName: string;
  /** Used in the success message: "Claude" → "Claude CLI updated." */
  shortName: string;
  cli: AccountInfo["cli"];
  buttonVariant?: "primary" | "secondary";
  children?: ReactNode;
}) {
  const [updateCli, { isLoading: isUpdatingCli }] =
    useUpdateProviderCliMutation();
  const [updateResult, setUpdateResult] = useState<string | null>(null);
  const installation = useProviderCliInstallation(providerId);

  const handleUpdateCli = async () => {
    setUpdateResult(null);
    try {
      const res = await updateCli(providerId).unwrap();
      setUpdateResult(
        res.success ? `${shortName} CLI updated.` : res.output || "Update failed.",
      );
    } catch (error) {
      setUpdateResult(extractErrorMessage(error, "Update failed."));
    }
  };

  if (installation.detectionFailed) {
    return (
      <SettingsSection title="CLI">
        <SettingsRow title={cliName} description="Mains couldn’t check the CLI installation.">
          <Button variant={buttonVariant} onClick={installation.recheck} isLoading={installation.isChecking}>
            Recheck
          </Button>
        </SettingsRow>
      </SettingsSection>
    );
  }

  if (installation.installed === false) {
    const { installCommand, setupGuideUrl, isChecking, recheck } = installation;
    return (
      <SettingsSection title="CLI">
        <SettingsRow
          title={cliName}
          description={
            installCommand
              ? "Not installed. Install it in your terminal, then recheck."
              : `${shortName} is included with Mains but missing from this installation. Reinstall Mains, then recheck.`
          }
        >
          <div className="flex items-center gap-3">
            <Text as="span" size="xs" tone="subtle">
              Not installed
            </Text>
            <Button variant={buttonVariant} onClick={recheck} isLoading={isChecking}>
              Recheck
            </Button>
          </div>
        </SettingsRow>
        {installCommand && (
          <>
            <SettingsDivider />
            <SettingsRow
              title="Install"
              description={
                setupGuideUrl ? (
                  <>
                    Run this in your terminal.{" "}
                    <a
                      href={setupGuideUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
                    >
                      Open setup guide
                    </a>
                  </>
                ) : (
                  "Run this in your terminal."
                )
              }
            >
              <div className="flex w-fit max-w-full items-center gap-2 rounded-xl glass-input py-1 pr-1 pl-3">
                <Text as="code" size="s" className="min-w-0 truncate font-mono select-all">
                  {installCommand}
                </Text>
                <CopyButton
                  text={installCommand}
                  tooltip="Copy install command"
                  copiedTooltip="Copied!"
                />
              </div>
            </SettingsRow>
          </>
        )}
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="CLI">
      <SettingsRow
        title={cliName}
        description={
          cli?.version
            ? `Version ${cli.version}${cli.channel ? ` · ${cli.channel} channel` : ""}`
            : "Version unknown"
        }
      >
        <div className="flex items-center gap-3">
          {updateResult && (
            <Text as="span" size="xs" tone="subtle">
              {updateResult}
            </Text>
          )}
          {cli?.updateMethod === "app" ? (
            <Text as="span" size="s" tone="subtle">
              Updates with Mains
            </Text>
          ) : (
            <Button
              variant={buttonVariant}
              onClick={handleUpdateCli}
              disabled={isUpdatingCli}
              className="gap-1 flex items-center"
            >
              {isUpdatingCli ? (
                <AsciiSpinner variant="null" kind="download" />
              ) : null}
              {isUpdatingCli ? "Updating…" : "Update CLI"}
            </Button>
          )}
        </div>
      </SettingsRow>
      {children}
    </SettingsSection>
  );
}

/**
 * Account section shared by the provider pages. The page decides which
 * account type counts as "signed in" for its provider and passes the resolved
 * row content; this component owns the skeleton / API-key / signed-out /
 * missing-CLI states. A missing CLI can't sign in, so its row says to install
 * it rather than repeating the provider's sign-in instructions.
 */
export function ProviderAccountSection({
  providerId,
  isLoading,
  isUnavailable = false,
  signedIn,
  isApiKey = false,
  notSignedInDescription,
  action,
}: {
  providerId: string;
  isLoading: boolean;
  isUnavailable?: boolean;
  /** Resolved row content when the provider-specific account type matched. */
  signedIn: { title: string; description: string; plan?: string } | null;
  /** Providers that support API-key auth (Claude, Codex) pass this branch. */
  isApiKey?: boolean;
  notSignedInDescription: string;
  action?: ReactNode;
}) {
  const { installed, installCommand, label } = useProviderCliInstallation(providerId);
  return (
    <SettingsSection title="Account">
      {installed === false ? (
        <SettingsRow
          title="Not signed in"
          description={
            installCommand
              ? `Install the ${label} CLI below, then sign in.`
              : `Reinstall Mains to restore ${label}, then sign in.`
          }
        >
          <Text as="span" size="xs" tone="subtle">
            No account
          </Text>
        </SettingsRow>
      ) : isLoading ? (
        <div className="flex items-center justify-between py-4">
          <div className="flex flex-col gap-1.5">
            <div className="h-4 w-40 rounded bg-primary-200/50 dark:bg-primary-700/30 animate-pulse" />
            <div className="h-3 w-24 rounded bg-primary-200/30 dark:bg-primary-700/20 animate-pulse" />
          </div>
          <div className="h-4 w-12 rounded bg-primary-200/50 dark:bg-primary-700/30 animate-pulse" />
        </div>
      ) : isUnavailable ? (
        <SettingsRow title="Account unavailable" description="Could not check the account on this computer.">
          {action}
        </SettingsRow>
      ) : signedIn ? (
        <SettingsRow title={signedIn.title} description={signedIn.description}>
          {(signedIn.plan || action) && (
            <div className="flex items-center gap-3">
              {signedIn.plan && <Text as="span" weight="medium">{signedIn.plan}</Text>}
              {action}
            </div>
          )}
        </SettingsRow>
      ) : isApiKey ? (
        <SettingsRow title="Authentication" description="Connected via API key">
          <Text as="span" tone="subtle">
            API Key
          </Text>
        </SettingsRow>
      ) : (
        <SettingsRow title="Not signed in" description={notSignedInDescription}>
          {action ?? <Text as="span" size="xs" tone="subtle">
            No account
          </Text>}
        </SettingsRow>
      )}
    </SettingsSection>
  );
}

export function formatResetDate(resetsAt: number): string {
  const date = new Date(resetsAt * 1000);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  if (isToday) {
    return `Resets ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }
  return `Resets ${date.toLocaleDateString([], { month: "short", day: "numeric" })}`;
}

export interface ProviderUsageRow {
  /** Optional bucket heading used when a provider exposes multiple allowances. */
  group?: string;
  label: string;
  /** Null means explicitly unlimited. */
  usedPercent: number | null;
  /** Maximum decimal places in the remaining percentage. Defaults to whole percentages. */
  percentDigits?: 0 | 1;
  amount?: string;
  reached?: boolean;
  resetsAt?: number;
  used?: number;
  total?: number;
}

export function buildProviderUsageRows(usage: RateLimitInfo | null | undefined): ProviderUsageRow[] {
  const buckets = Object.values(usage?.rateLimitsByLimitId ?? {});
  return (buckets.length ? buckets : [usage]).flatMap((bucket) =>
    [bucket?.primary, bucket?.secondary].flatMap((window) =>
      window && Number.isFinite(window.usedPercent)
        ? [{ ...window, label: window.label ?? "Usage limit", percentDigits: 1 as const }]
        : [],
    ),
  );
}

export interface ProviderUsageSummary {
  label: string;
  value: string;
  description?: string;
}

/**
 * What sits beside the meter: a bare `N% left`, or the provider's own counts
 * (`24 / 200`) when it reports them.
 */
export type UsageReadout = "percentLeft" | "counts";

export function formatUsageRemaining({ usedPercent, percentDigits = 0 }: ProviderUsageRow): string | null {
  if (usedPercent === null) return null;
  const remaining = 100 - Math.min(100, Math.max(0, usedPercent));
  return remaining.toLocaleString(undefined, { maximumFractionDigits: percentDigits });
}

/**
 * One rate-limit row. The meter always draws what's left; `readout` only picks
 * the number beside it — a bare percentage (Codex) or, where a provider reports
 * raw counts, how many of them are left (e.g. `176 / 200`). The counts read
 * the same direction as the bar: the leading number is the remainder, not the
 * consumption. They fall back to the percentage when the provider didn't send
 * them, so the text never contradicts the bar.
 */
function UsageRateLimitRow({
  row,
  readout,
}: {
  row: ProviderUsageRow;
  readout: UsageReadout;
}) {
  const remaining = formatUsageRemaining(row);
  const hasCounts = typeof row.used === "number" && typeof row.total === "number";
  // Clamped: a provider that reports more used than it entitles (or a snapshot
  // caught mid-reset) shouldn't render a negative remainder.
  const remainingCount = hasCounts ? Math.max(0, row.total! - row.used!) : 0;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Text as="span" weight="medium">
          {row.label}
        </Text>
        {row.amount && (
          <Text as="span" size="xs" tone="subtle" className="tabular-nums [overflow-wrap:anywhere]">
            {row.amount}
          </Text>
        )}
        {!!row.resetsAt && (
          <Text as="span" size="xs" tone="subtle">
            {formatResetDate(row.resetsAt)}
          </Text>
        )}
      </div>
      <div className="flex min-w-0 max-w-full items-center gap-3">
        {row.usedPercent !== null && (
          <UsageTicks usedPercent={row.usedPercent} percentDigits={row.percentDigits} label={row.label} className="w-47 min-w-0 justify-between gap-0" />
        )}
        {remaining === null ? (
          <Text as="span" tone="subtle">Unlimited</Text>
        ) : row.reached ? (
          <Text as="span" tone="warning" className="shrink-0">Limit reached</Text>
        ) : readout === "counts" && hasCounts ? (
          <Text as="span" tone="subtle" align="right" className="w-28 shrink-0 tabular-nums">
            {`${remainingCount.toLocaleString()} / ${row.total!.toLocaleString()}`}
          </Text>
        ) : (
          <Text as="span" tone="subtle" align="right" className="min-w-16 shrink-0 whitespace-nowrap tabular-nums">
            {remaining}% left
          </Text>
        )}
      </div>
    </div>
  );
}

/** Usage / rate-limit section shared by provider settings. */
export function ProviderUsageSection({
  title = "Usage",
  emptyMessage = "No usage data available",
  isLoading,
  rows,
  readout,
  notice,
  summary,
  summaryAction,
}: {
  title?: string;
  emptyMessage?: string;
  isLoading: boolean;
  rows: ProviderUsageRow[];
  readout: UsageReadout;
  notice?: string;
  summary?: ProviderUsageSummary;
  summaryAction?: ReactNode;
}) {
  const groups = rows.reduce<
    Array<{ label?: string; rows: ProviderUsageRow[] }>
  >((result, row) => {
    let group = result.find((candidate) => candidate.label === row.group);
    if (!group) {
      group = { label: row.group, rows: [] };
      result.push(group);
    }
    group.rows.push(row);
    return result;
  }, []);

  return (
    <SettingsSection title={title}>
      {isLoading ? (
        <div className="divide-y divide-primary-200/50 dark:divide-primary-800/20">
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center justify-between py-4">
              <div className="flex flex-col gap-1.5">
                <div className="h-3 w-36 rounded bg-primary-200/50 dark:bg-primary-700/30 animate-pulse" />
                <div className="h-3 w-24 rounded bg-primary-200/30 dark:bg-primary-700/20 animate-pulse" />
              </div>
              <div className="flex items-center gap-3">
                <div className="animate-pulse">
                  <UsageTicks usedPercent={100} label="Loading usage" />
                </div>
                <div className="h-4 w-16 rounded bg-primary-200/50 dark:bg-primary-700/30 animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <>
          {notice && (
            <div
              role="status"
              className="border-b border-primary-200/50 py-3 dark:border-primary-800/20"
            >
              <Text as="span" size="xs" tone="warning" weight="medium">
                {notice}
              </Text>
            </div>
          )}
          {rows.length > 0 ? (
            <div>
              {groups.map((group, groupIndex) => (
                <div
                  key={group.label ?? "usage"}
                  className={
                    groupIndex === 0
                      ? ""
                      : "border-t border-primary-200/60 dark:border-primary-800/20"
                  }
                >
                  {group.label && (
                    <div className="pb-0.5 pt-3">
                      <Text
                        as="span"
                        size="xs"
                        tone="subtle"
                        weight="medium"
                      >
                        {group.label}
                      </Text>
                    </div>
                  )}
                  <div className="divide-y divide-primary-200/50 dark:divide-primary-800/20">
                    {group.rows.map((row, rowIndex) => (
                      <UsageRateLimitRow
                        key={`${row.label}-${rowIndex}`}
                        row={row}
                        readout={readout}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : !summary ? (
            <div className="px-4 py-3">
              <Text as="span" tone="subtle">
                {emptyMessage}
              </Text>
            </div>
          ) : null}
          {summary && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary-200/60 py-3 dark:border-primary-800/20">
              <div className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
                <Text as="span" weight="medium">
                  {summary.label}
                </Text>
                {summary.description && (
                  <Text as="span" size="xs" tone="subtle">
                    {summary.description}
                  </Text>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3 whitespace-nowrap">
                <Text as="span" tone="subtle" align="right">
                  {summary.value}
                </Text>
                {summaryAction}
              </div>
            </div>
          )}
        </>
      )}
    </SettingsSection>
  );
}

/** Display label for the currently selected structured-output schema. */
export function selectedSchemaLabel(config: {
  structuredOutputs?: Record<string, { name?: string }>;
  structuredOutputsSelectedId?: string | null;
}): string {
  const id = config.structuredOutputsSelectedId ?? null;
  if (!id) return "Off";
  return config.structuredOutputs?.[id]?.name ?? "Off";
}

function ActiveAgentSection({ variant, label }: { variant: Exclude<ProviderVariant, "history">; label: string }) {
  const { spacesById, visibleAgentCount, isUpdating, canActivate, toggleAgent } = useAgentSpaces();
  const space = spacesById.get(variant);
  const enabled = !!space && !space.isArchived;
  const isLastActiveAgent = enabled && visibleAgentCount === 1;
  const needsCli = !enabled && !canActivate(variant);

  return (
    <SettingsSection>
      <SettingsRow
        title="Active agent"
        description={isLastActiveAgent
          ? "At least one agent must stay active."
          : needsCli
            ? `Mains must detect the ${label} CLI before you can activate this agent.`
            : `Show ${label} in the agent picker.`}
      >
        <Toggle
          enabled={enabled}
          disabled={!space || isLastActiveAgent || needsCli || isUpdating}
          aria-label="Active agent"
          onChange={async () => {
            try {
              await toggleAgent(variant);
            } catch (error) {
              toast.error(extractErrorMessage(error, "Failed to update active agent"));
            }
          }}
        />
      </SettingsRow>
    </SettingsSection>
  );
}

function ProviderTextGeneration({ agent }: { agent: ProviderVariantDescriptor }) {
  const { config, updating, updateConfig } = useProviderSettings<TextGenerationConfig>(agent.providerId);
  return <TextGenerationSection agent={agent} config={config} disabled={updating}
    onChange={(textGeneration) => void updateConfig({ textGeneration })} />;
}

export function ProviderSettingsLayout({
  title,
  provider,
  isLoading,
  error,
  children,
  className = "",
}: {
  title: string;
  provider: ProviderData;
  isLoading: boolean;
  error: unknown;
  children: ReactNode;
  className?: string;
}) {
  const missingProvider = !isLoading && !error && !provider;
  const agent = provider && getProviderVariantById(provider.id);

  return (
    <SettingsPageShell
      title={title}
      isLoading={isLoading}
      error={error || missingProvider || undefined}
      errorMessage={`${title} provider not found. Make sure it is configured in the database.`}
      className={className}
    >
      {agent && agent.variant !== "history" && <>
        <ActiveAgentSection variant={agent.variant} label={agent.label} />
        {/* Above the page's own sections, whose late data would push a linked section out of view. */}
        <ProviderTextGeneration agent={agent} />
      </>}
      {children}
    </SettingsPageShell>
  );
}
