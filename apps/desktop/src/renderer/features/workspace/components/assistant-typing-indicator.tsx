import { isAssistantRobotShape, type Assistant } from "@mains/contracts/assistants";
import { Text } from "@/components/ui";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { AssistantRobotPreview } from "@/features/assistants/components/assistant-robot-avatar";
import { useTransportStatus } from "@/features/relay/hooks/use-backend-connection";
import { plainActivityText } from "../lib/run-activity";
import { useAsyncQuestionDialog } from "./tools/async-question-dialog";

export function AssistantTypingIndicator({ assistant, thinkingText, queued = false, awaitingInput = false, sleeping = false }: {
  assistant?: Pick<Assistant, "id" | "name" | "avatar">;
  thinkingText?: string;
  queued?: boolean;
  awaitingInput?: boolean;
  sleeping?: boolean;
}) {
  const questions = useAsyncQuestionDialog();
  const connected = useTransportStatus() === "connected";
  if (!connected || awaitingInput || questions?.dialog) return null;
  const activity = thinkingText && plainActivityText(thinkingText);
  const shape = assistant?.avatar.shape;
  const state = queued ? "queued" : sleeping ? "idle" : "thinking";
  return <div role="status" aria-label={`${assistant?.name ?? "Mate"} is ${queued ? "queued" : sleeping ? "sleeping" : "responding"}`} className="flex min-w-0 items-center gap-2.5">
    {isAssistantRobotShape(shape)
      ? <AssistantRobotPreview shape={shape} state={state} presentation="status" className="size-8" />
      : assistant && <AssistantAvatar avatar={assistant.avatar} seed={assistant.id} working={!sleeping} className="size-8" />}
    <Text as="span" size="sm" tone="subtle"
      className={queued || sleeping ? "truncate" : "min-w-0 max-w-120 truncate shine-text [--shine-text-base:var(--color-primary-600)] dark:[--shine-text-base:var(--color-primary-400)]"}>
      {queued ? "Queued" : sleeping ? "Sleeping" : activity || "Thinking"}
    </Text>
  </div>;
}
