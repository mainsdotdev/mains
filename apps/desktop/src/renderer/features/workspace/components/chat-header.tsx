import { getProviderVariantById, type ProviderVariant } from "@/lib/provider-variants";
import { chatLabel } from "@/components/layout/sidebar/chat-item";
import { useGetRunByIdQuery } from "@/lib/redux/api";
import type { Run } from "../types";
import { ProjectChatHeader } from "./project-chat-header";

export function ChatHeader({ runId, variant, fallbackRun }: {
  runId: string;
  variant: ProviderVariant;
  fallbackRun?: Pick<Run, "id" | "title" | "goal" | "providerId" | "previousProviderIds" | "isReplica">;
}) {
  // currentData clears on a chat switch and follows title updates from either
  // the generated title or the chat's Rename action.
  const { currentData } = useGetRunByIdQuery(runId);
  // Sidebar navigation already loaded this run. Use that title until its
  // individual query is ready, without carrying over the previous chat's title.
  const run = currentData ?? (fallbackRun?.id === runId ? fallbackRun : undefined);
  const title = run ? chatLabel({ title: run.title ?? null, goal: run.goal }) : "Untitled chat";
  const runVariant = getProviderVariantById(run?.providerId ?? "")?.variant ?? variant;

  return (
    <ProjectChatHeader title={title} run={run} variant={runVariant} previousProviderIds={run?.previousProviderIds}
      isActive className="hidden md:flex" />
  );
}
