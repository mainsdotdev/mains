import { randomUUID } from "node:crypto";
import type { DriverOutcome, WorkRunEventHandler, WorkRunUsage } from "../../../../../shared/adapter.types";
import type { PiEvent } from "./pi-rpc";
import { toolInput, toolName } from "./pi-tools";

/** One Mains turn can contain multiple Pi model responses, tool batches and retries. */
export function projectPiTurn(model: string, onEvent: WorkRunEventHandler) {
  const usage: WorkRunUsage = { model, numTurns: 0 };
  const inputs = new Map<string, Record<string, unknown>>();
  const stream = "pi-" + randomUUID();
  let generation = 0;
  let text = "";
  let thought = "";
  let stopReason: string | undefined;
  let error: string | undefined;

  async function preview(thinking: boolean) {
    await onEvent({
      type: "artifact", kind: "report", ephemeral: true,
      content: thinking ? thought : text,
      metadata: { source: thinking ? "agent_thought_streaming" : "agent_message_streaming" },
      streamId: thinking ? stream + "-thought" : stream + "-" + generation,
    });
  }

  return async (event: PiEvent): Promise<DriverOutcome | undefined> => {
    switch (event.type) {
      case "message_update": {
        const update = event.assistantMessageEvent;
        if (update.type === "text_delta" && update.delta) {
          text += update.delta;
          await preview(false);
        } else if (update.type === "thinking_delta" && update.delta) {
          thought += update.delta;
          await preview(true);
        }
        break;
      }
      case "message_end": {
        const message = event.message;
        if (message.role !== "assistant") break;
        stopReason = message.stopReason;
        error = message.errorMessage;
        const tokens = message.usage;
        usage.numTurns = (usage.numTurns ?? 0) + 1;
        if (tokens) {
          usage.inputTokens = (usage.inputTokens ?? 0) + tokens.input;
          usage.outputTokens = (usage.outputTokens ?? 0) + tokens.output;
          usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + tokens.cacheRead;
          usage.cacheWriteTokens = (usage.cacheWriteTokens ?? 0) + tokens.cacheWrite;
          usage.totalCostUsd = (usage.totalCostUsd ?? 0) + (tokens.cost?.total ?? 0);
        }
        if (thought) {
          thought = "";
          await preview(true);
        }
        const finalText = message.content.filter(part => part.type === "text").map(part => part.text).join("");
        if (finalText) {
          await onEvent({
            type: "artifact", kind: "report", content: finalText,
            metadata: {
              source: "agent_message", streamId: stream + "-" + generation,
              messagePhase: stopReason === "toolUse" ? "commentary" : "final_answer",
            },
          });
        } else if (text) {
          text = "";
          await preview(false);
        }
        generation++;
        text = "";
        break;
      }
      case "tool_execution_start": {
        const input = toolInput(event.toolName, event.args);
        inputs.set(event.toolCallId, input);
        await onEvent({
          type: "tool_call", toolName: toolName(event.toolName), input, startedAt: Date.now(),
          metadata: { phase: "start", toolCallId: event.toolCallId },
        });
        break;
      }
      case "tool_execution_end": {
        const output = event.result.content.filter(part => part.type === "text").map(part => part.text).join("\n");
        await onEvent({
          type: "tool_call", toolName: toolName(event.toolName), input: inputs.get(event.toolCallId),
          output, error: event.isError ? output || "Pi tool failed" : undefined, endedAt: Date.now(),
          terminalStatus: event.isError ? "error" : "done",
          metadata: { phase: "complete", toolCallId: event.toolCallId },
        });
        inputs.delete(event.toolCallId);
        break;
      }
      case "agent_settled":
        if (event.aborted || stopReason === "aborted") return { status: "canceled", usage, stopReason };
        if (stopReason !== "stop") {
          return { status: "failed", usage, stopReason, summary: error || "Pi ended before finishing the response." };
        }
        return { status: "succeeded", usage, stopReason };
    }
    return undefined;
  };
}
