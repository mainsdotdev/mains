import { readSpendControlLimit } from "@mains/contracts/provider-usage";
import type { RateLimitInfo, RateLimitSnapshotInfo } from "./adapter.types";

/** The single-bucket view can carry a cap absent from a sparse bucket map. */
export function codexUsageBuckets(usage: RateLimitInfo): Map<string, RateLimitSnapshotInfo> {
  const buckets = new Map(Object.entries(usage.rateLimitsByLimitId ?? {}));
  const id = usage.limitId ?? "codex";
  const root = buckets.get(id);
  if (root) buckets.set(id, { ...usage, ...root });
  else if (!buckets.size || usage.primary || usage.secondary || usage.individualLimit || usage.credits?.unlimited) {
    buckets.set(id, usage);
  }
  return buckets;
}

/** Format decimal strings exactly, including sub-cent amounts. */
function usd(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  return `$${whole}.${fraction.padEnd(2, "0")}`;
}

function credits(value: string): string {
  return `${value} ${/^1(?:\.0+)?$/.test(value) ? "credit" : "credits"}`;
}

export interface CodexSpendingRow {
  label: string;
  amount?: string;
  /** No meter when the account has no cap. */
  usedPercent: number | null;
  resetsAt?: number;
  reached?: boolean;
}

export function codexSpendingRow(snapshot: RateLimitSnapshotInfo): CodexSpendingRow | undefined {
  const cap = readSpendControlLimit(snapshot.individualLimit);
  if (!cap) {
    if (snapshot.credits?.unlimited === true) return { label: "Credits", usedPercent: null };
    return;
  }
  const unlimited = cap.limit === "unlimited";
  const dollars = cap.unit === "usd";
  const amount = unlimited
    ? `${dollars ? usd(cap.used) : credits(cap.used)} used`
    : `${dollars ? usd(cap.used) : cap.used} of ${dollars ? usd(cap.limit) : credits(cap.limit)} used`;
  return {
    label: "Spending limit",
    amount,
    usedPercent: unlimited ? null : 100 - cap.remainingPercent,
    ...(cap.resetsAt > 0 ? { resetsAt: cap.resetsAt } : {}),
    ...(!unlimited && snapshot.spendControlReached === true ? { reached: true } : {}),
  };
}
