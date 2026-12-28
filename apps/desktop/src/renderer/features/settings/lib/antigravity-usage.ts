import type { RateLimitInfo } from "../../../../shared/adapter.types";
import type { ProviderUsageRow } from "../components/provider-settings-shared";

export function buildAntigravityUsageRows(limits: RateLimitInfo | null | undefined): ProviderUsageRow[] {
  return Object.values(limits?.rateLimitsByLimitId ?? {}).flatMap((limit) =>
    [limit.primary, limit.secondary].flatMap((window) => window ? [{
      group: limit.limitName,
      label: window.label ?? "Usage limit",
      usedPercent: window.usedPercent,
      percentDigits: 1 as const,
      resetsAt: window.resetsAt,
      reached: window.usedPercent >= 100,
    }] : []),
  );
}
