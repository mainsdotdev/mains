/** Omission preserves the original detailed providers:getRateLimits read. */
export type RateLimitReadMode = "summary" | "details";

export interface SpendControlLimit {
  /** Older Codex versions omit the unit for credits. */
  unit?: "credit" | "usd";
  limit: string;
  used: string;
  remainingPercent: number;
  resetsAt: number;
}

const isAmount = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 && /^\d+(?:\.\d+)?$/.test(value);

/** Keep the original decimals across IPC. Unknown units must never be relabeled as credits. */
export function readSpendControlLimit(value: unknown): SpendControlLimit | undefined {
  if (!value || typeof value !== "object") return;
  const { unit, limit, used, remainingPercent, resetsAt } = value as Record<string, unknown>;
  if (unit !== undefined && unit !== "credit" && unit !== "usd") return;
  if ((!isAmount(limit) && limit !== "unlimited") || !isAmount(used)) return;
  if (typeof remainingPercent !== "number" || !Number.isFinite(remainingPercent) ||
      typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return;
  return {
    ...(unit ? { unit } : {}), limit, used, resetsAt,
    remainingPercent: Math.min(100, Math.max(0, remainingPercent)),
  };
}
