import type { CodexAppServer } from "./codex-app-server.client";

const NO_SUGGESTION = "NO_SUGGESTION";
const PROMPT = [
  "Suggest the next message the user is likely to type in this conversation.",
  "Write one specific request from the user's perspective, in the language of their latest message.",
  "Use at most 24 words of plain text, with no label or quotation marks.",
  `If the conversation is finished or there is no clear follow-up, write ${NO_SUGGESTION}.`,
  "Do not use tools or act on the request.",
].join(" ");

const MAX_RECENT_THREADS = 64;
const SAMPLE_TIMEOUT_MS = 28_000;

type Sample = { turnId: string; result: Promise<string | null> };
type ServerSamples = { unavailable?: true; byThread: Map<string, Sample> };

export function createCodexFollowUpSuggestions() {
  const servers = new WeakMap<CodexAppServer, ServerSamples>();

  return async function suggestFollowUp(server: CodexAppServer | null, threadId: string, turnId: string): Promise<string | null> {
    if (!server?.isRunning) return null;
    let samples = servers.get(server);
    if (!samples) {
      samples = { byThread: new Map() };
      servers.set(server, samples);
    }
    if (samples.unavailable) return null;
    const cached = samples.byThread.get(threadId);
    if (cached?.turnId === turnId) return cached.result;

    // Sample a thread already loaded by the chat. Reopening an unloaded thread
    // for a hint could compete with a continuation for the native writer.
    const result = server.sendRequest("thread/sample", {
      threadId,
      expectedTurnId: turnId,
      prompt: PROMPT,
      effort: "low",
      threadSource: "composer_predictions",
      turnTrigger: "composer_predictions",
      responsesapiClientMetadata: { generation_trigger: "composer_prediction" },
    }, SAMPLE_TIMEOUT_MS).then((response) => {
      if (!server.isRunning || response?.sourceTurnId !== turnId || typeof response.text !== "string") return null;
      const text = response.text.trim().replace(/\s+/g, " ");
      return text && text !== NO_SUGGESTION && text.length <= 320 ? text : null;
    }).catch((error: unknown) => {
      if (error instanceof Error && "code" in error) {
        // Older servers reject unknown methods while decoding the request.
        if (error.code === -32601 || (error.code === -32600 && error.message.includes("unknown variant `thread/sample`"))) {
          samples.unavailable = true;
        }
      }
      return null;
    });

    samples.byThread.delete(threadId);
    samples.byThread.set(threadId, { turnId, result });
    const oldest = samples.byThread.keys().next().value;
    if (samples.byThread.size > MAX_RECENT_THREADS && oldest !== undefined) samples.byThread.delete(oldest);
    return result;
  };
}
