import { useCallback } from "react";
import type { PlanDecisionPayload, PlanExitConfig } from "@mains/contracts/plan-decision";
import { getTransport } from "@/lib/transport";
import { isExitPlanApproval, submitPlanDecision } from "../lib/plan-approval";
import type { ToolApprovalRequest } from "./use-tool-approval";
import type { useWorkspacePage } from "./use-workspace-page";
import { useShownRequest } from "./use-waiting-chats";

export function usePlanApproval({ ws, approval, accountId, planExit }: {
  ws: Pick<ReturnType<typeof useWorkspacePage>, "activeRunId" | "composerRun" | "conversationSettings" | "handleSettingsConfigChange">;
  approval?: ToolApprovalRequest;
  accountId?: string;
  planExit?: PlanExitConfig;
}) {
  const planApproval = isExitPlanApproval(approval) ? approval : undefined;
  // The transcript's plan card answers this one instead of the dialog.
  useShownRequest(planApproval?.runId);
  const runId = ws.activeRunId ?? ws.composerRun?.id;
  const transport = getTransport();
  const { conversationSettings: { config }, handleSettingsConfigChange } = ws;
  const decide = useCallback(async (toolCallId: number, decision: PlanDecisionPayload["decision"], feedback?: string) => {
    if (!runId || !accountId) throw new Error("Open the plan's conversation before deciding it.");
    return submitPlanDecision({ runId, accountId, toolCallId, decision, ...(feedback !== undefined && { feedback }),
      approvalRequestId: planApproval?.requestId, approvalToken: planApproval?.approvalToken }, async () => {
      if (decision !== "apply" || !planExit) return;
      const current = config as Record<string, unknown>;
      if (current[planExit.key] === planExit.planValue && !await handleSettingsConfigChange({ [planExit.key]: planExit.nextValue })) {
        throw new Error("Could not save the plan execution settings. Retry.");
      }
    }, transport);
  }, [runId, accountId, planApproval, planExit, transport, config, handleSettingsConfigChange]);
  const apply = useCallback((toolCallId: number) => decide(toolCallId, "apply"), [decide]);
  const dismiss = useCallback((toolCallId: number) => decide(toolCallId, "dismiss"), [decide]);
  const revise = useCallback((toolCallId: number, feedback: string) => decide(toolCallId, "revise", feedback), [decide]);
  return { blockingApproval: planApproval ? undefined : approval, planApproval, apply, dismiss, revise };
}
