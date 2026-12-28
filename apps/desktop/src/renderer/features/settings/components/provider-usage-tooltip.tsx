import type { ReactNode } from "react";
import type { ProviderId, StoredProviderId } from "@mains/contracts/provider-ids";
import { LEGACY_COPILOT_PROVIDER_ID, PROVIDER_IDS } from "@mains/contracts/provider-ids";
import {
  Text,
  Tooltip,
  UsageTicks,
  type TooltipPosition,
} from "@/components/ui";
import { useGetProviderRateLimitsQuery } from "@/lib/redux/api/providersApi";
import { buildAntigravityUsageRows } from "../lib/antigravity-usage";
import { buildClaudeUsageRows } from "../lib/claude-usage";
import { buildCodexUsageRows } from "../lib/codex-usage";
import {
  formatResetDate,
  formatUsageRemaining,
  type ProviderUsageRow,
} from "./provider-settings-shared";

export function ProviderUsageContent({
  providerId,
  name,
}: {
  providerId: ProviderId;
  name?: string;
}) {
  // Mounted only when a tooltip opens. Antigravity's backend cache is retired
  // by /usage, so reopening always checks that cache for a fresh snapshot.
  const { data, isLoading, isError } = useGetProviderRateLimitsQuery(
    providerId,
    {
      refetchOnMountOrArgChange: providerId === PROVIDER_IDS.antigravity ? true : 30,
      pollingInterval: 60000,
      skipPollingIfUnfocused: true,
    },
  );
  const rows: ProviderUsageRow[] =
    providerId === PROVIDER_IDS.antigravity
      ? buildAntigravityUsageRows(data)
      : providerId === PROVIDER_IDS.codex
        ? buildCodexUsageRows(data)
        : providerId === PROVIDER_IDS.claude
          ? buildClaudeUsageRows(data)
          : [data?.primary, data?.secondary].flatMap((window) =>
              window ? [{ ...window, label: window.label ?? "Usage limit" }] : [],
            );
  const validRows = rows.filter((row) => row.usedPercent === null || Number.isFinite(row.usedPercent));

  return (
    <div className={name ? "w-64 max-w-[calc(100vw-3rem)] space-y-3 whitespace-normal p-3" : "space-y-2 whitespace-normal"}>
      <div className="flex items-center justify-between gap-3">
        {name && <Text as="span" size="xs" weight="medium">{name}</Text>}
        <Text as="span" size="xxs" tone="subtle">
          Usage limits
        </Text>
      </div>
      {validRows.length > 0 ? (
        validRows.map((row, index) => {
          const remaining = formatUsageRemaining(row);
          const counts =
            Number.isFinite(row.used) && Number.isFinite(row.total);
          return (
            <div
              key={`${row.group ?? ""}:${row.label}:${index}`}
              className="space-y-1.5"
            >
              {row.group && row.group !== validRows[index - 1]?.group && (
                <Text as="div" size="xxs" tone="subtle">
                  {row.group}
                </Text>
              )}
              <div className="flex items-center justify-between gap-3">
                <Text as="span" size="xs">
                  {row.label}
                </Text>
                <Text
                  as="span"
                  size="xs"
                  weight="medium"
                  tone={row.reached ? "warning" : undefined}
                  className="shrink-0 tabular-nums"
                >
                  {remaining === null ? "Unlimited" : row.reached ? "Limit reached" : `${remaining}% left`}
                </Text>
              </div>
              {row.usedPercent !== null && (
                <UsageTicks
                  usedPercent={row.usedPercent}
                  percentDigits={row.percentDigits}
                  label={row.label}
                  className="justify-between gap-0"
                />
              )}
              {row.amount && (
                <Text as="div" size="xxs" tone="subtle" className="tabular-nums [overflow-wrap:anywhere]">
                  {row.amount}
                </Text>
              )}
              <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5">
                {row.resetsAt && Number.isFinite(row.resetsAt) ? (
                  <Text as="span" size="xxs" tone="subtle">
                    {formatResetDate(row.resetsAt)}
                  </Text>
                ) : null}
                {counts && (
                  <Text
                    as="span"
                    size="xxs"
                    tone="subtle"
                    className="tabular-nums"
                  >
                    {Math.max(0, row.total! - row.used!).toLocaleString()} /{" "}
                    {row.total!.toLocaleString()} left
                  </Text>
                )}
              </div>
            </div>
          );
        })
      ) : (
        <Text as="div" size="xs" tone="subtle" role="status">
          {isLoading
            ? "Loading usage limits…"
            : isError
              ? "Couldn’t load usage limits"
              : "No usage data available"}
        </Text>
      )}
    </div>
  );
}

export function ProviderUsageTooltip({
  id,
  providerId,
  name,
  position,
  children,
}: {
  id: string;
  providerId: StoredProviderId;
  name: string;
  position: TooltipPosition;
  children: ReactNode;
}) {
  return (
    <Tooltip
      id={id}
      content={providerId === LEGACY_COPILOT_PROVIDER_ID
        ? <div className="px-3 py-2 text-xs">{name} · Read-only history</div>
        : <ProviderUsageContent providerId={providerId} name={name} />}
      position={position}
      delay={250}
      hideOnClick
      constrainToViewport
      interactive
      surface="bare"
      className="max-h-[calc(100vh-1rem)] overflow-y-auto rounded-2xl border-[0.5px] border-primary-950/8 bg-primary-50 dark:border-primary/10 dark:bg-primary-950"
    >
      {children}
    </Tooltip>
  );
}
