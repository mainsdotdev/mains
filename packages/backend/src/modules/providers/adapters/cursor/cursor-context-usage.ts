import type { WorkRunContextUsageEvent } from "../../../../../shared/adapter.types";
import { acpContextUsage } from "../acp/acp-events";

interface GrokSessionInfo {
  model?: unknown;
  context?: { used?: unknown; total?: unknown };
}

export function trackCursorContextUsage(sessionId: string, isGrok: boolean, publish: (usage: WorkRunContextUsageEvent) => void) {
  let latest: WorkRunContextUsageEvent | undefined;

  function publishChange(next: WorkRunContextUsageEvent) {
    if (latest?.totalTokens === next.totalTokens && latest.maxTokens === next.maxTokens && latest.model === next.model) return;
    latest = next;
    publish(next);
  }

  return {
    observe(params: unknown) {
      const message = params as {
        sessionId?: unknown;
        _meta?: { totalTokens?: unknown; isReplay?: unknown };
        update?: { sessionUpdate?: string; used?: unknown; size?: unknown; _meta?: { isReplay?: unknown } };
      } | undefined;
      if (message?.sessionId !== sessionId || message._meta?.isReplay || message.update?._meta?.isReplay) return;
      // Grok includes occupancy on the update envelope. Prompt result totals are billed usage.
      const next = message.update?.sessionUpdate === "usage_update"
        ? acpContextUsage(message.update.used, message.update.size)
        : isGrok ? acpContextUsage(message._meta?.totalTokens, latest?.maxTokens) : undefined;
      if (next) publishChange({ ...next, model: latest?.maxTokens === next.maxTokens ? latest.model : undefined });
    },

    async refresh(read: () => Promise<unknown>, signal: AbortSignal) {
      const previous = latest;
      const reply = (await read()) as (GrokSessionInfo & { result?: GrokSessionInfo }) | undefined;
      // A notification accepted during the read may already carry a newer count.
      if (signal.aborted || previous !== latest) return;
      const info = reply?.result ?? reply;
      const next = acpContextUsage(info?.context?.used, info?.context?.total);
      if (next) publishChange({ ...next, model: typeof info?.model === "string" ? info.model : undefined });
    },
  };
}
