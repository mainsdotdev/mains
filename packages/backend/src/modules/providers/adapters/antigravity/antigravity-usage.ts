import type { RateLimitInfo, RateLimitSnapshotInfo } from "../../../../../shared/adapter.types";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, 160) || undefined : undefined;
}

/** Account quota from `agy usage --json`. ACP `/usage` is a human-readable report. */
export function parseAntigravityUsage(stdout: string): RateLimitInfo | null {
  const result = record(JSON.parse(stdout));
  const command = record(result?.command);
  if (result?.status !== "SUCCESS" || command?.name !== "usage") return null;
  const groups = record(command.data)?.groups;
  if (!Array.isArray(groups)) return null;

  const limits = new Map<string, RateLimitSnapshotInfo>();
  for (const item of groups.slice(0, 32)) {
    const group = record(item);
    const limitName = text(group?.name);
    if (!Array.isArray(group?.buckets)) continue;
    for (const entry of group.buckets.slice(0, 32)) {
      const bucket = record(entry);
      const limitId = text(bucket?.id);
      const remaining = bucket?.remaining_fraction;
      if (!limitId || limits.has(limitId) || typeof remaining !== "number" ||
          !Number.isFinite(remaining) || remaining < 0 || remaining > 1) continue;
      const reset = Date.parse(text(bucket?.reset_time) ?? "");
      limits.set(limitId, { limitId, limitName, primary: {
        label: text(bucket?.name) ?? text(bucket?.window),
        usedPercent: (1 - remaining) * 100,
        ...(Number.isFinite(reset) && reset > 0 && { resetsAt: Math.floor(reset / 1_000) }),
      } });
    }
  }

  return limits.size ? { limitId: "antigravity", rateLimitsByLimitId: Object.fromEntries(limits) } : null;
}
