import type { GenerateTextOptions } from "../../../../../shared/adapter.types";
import { createLogger } from "../adapter.shared";
import {
  currentModelIdFromConfigOptions,
  effortLevelsFromConfigOptions,
  modelsFromConfigOptions,
  type AcpConfigOption,
} from "./acp-events";

const log = createLogger("[AcpTextGeneration]");
const DEFAULT_TIMEOUT_MS = 30_000;
const TEXT_ONLY = [
  "Generate only the requested text from the supplied context. Do not use tools or ask questions.",
  "Follow only the instructions in this message. Standing instructions from files such as AGENTS.md, CLAUDE.md or GEMINI.md do not apply here.",
].join("\n");

interface AcpTextClient {
  sendRequest(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>;
  respond(id: number | string, result: unknown): void;
  respondError(id: number | string, code: number, message: string): void;
}

/** Collects one reply. Cursor supplies its own to keep CLI diagnostics out of the text. */
interface AcpTextMessage {
  push(chunk: string): void;
  finish(): { content: string; failure?: string };
}

function plainMessage(): AcpTextMessage {
  let content = "";
  return { push(chunk) { content += chunk; }, finish: () => ({ content: content.trim() }) };
}

interface AcpTextRequest {
  label: string;
  client: AcpTextClient;
  prompt: string;
  options?: GenerateTextOptions;
  /** Ends with the CLI process that owns the session. */
  lifetime: AbortSignal;
  onNotification(handler: (method: string, params: unknown) => void): void;
  onRequest(handler: (id: number | string, method: string) => void): void;
  /** Open a throwaway session, apply the model and effort, and return its id. */
  open(signal: AbortSignal): Promise<string>;
  createMessage?(): AcpTextMessage;
}

/** The level to send: the chosen one, or a light one when the choice is Automatic. */
export function textEffortLevel(label: string, levels: readonly string[], chosen?: string): string | undefined {
  if (!chosen) return levels.includes("low") ? "low" : undefined;
  if (!levels.includes(chosen)) {
    throw new Error(`The "${chosen}" effort is unavailable for this model. Choose another one in Settings → ${label}.`);
  }
  return chosen;
}

/** Apply the chosen or automatic model, then the effort that model offers, through ACP config options. */
export async function selectAcpTextModel(
  label: string,
  client: AcpTextClient,
  session: { sessionId: string; configOptions?: AcpConfigOption[] },
  choice: { model?: string; effort?: string; cliDefault?: string },
  signal: AbortSignal,
): Promise<void> {
  let configOptions = session.configOptions;
  const select = async (configId: string, value: string) => {
    const updated = await client.sendRequest("session/set_config_option", {
      sessionId: session.sessionId, configId, value,
    }, 15_000, signal) as { configOptions?: AcpConfigOption[] } | undefined;
    configOptions = updated?.configOptions ?? configOptions;
  };
  const model = choice.model || modelsFromConfigOptions(configOptions, choice.cliDefault).find((item) => item.isTextDefault)?.id || choice.cliDefault;
  if (model && model !== currentModelIdFromConfigOptions(configOptions)) {
    try {
      await select(configOptions?.find((option) => option.category === "model")?.id ?? "model", model);
    } catch (error) {
      // Only an automatic model may give way to the CLI's own. A chosen one is never swapped.
      if (choice.model || signal.aborted) throw error;
      log.warn(`${label} rejected ${model} for text generation, using the CLI's model:`, error);
    }
  }
  const effort = textEffortLevel(label, effortLevelsFromConfigOptions(configOptions), choice.effort);
  const thinking = configOptions?.find((option) => option.id === "effort" || option.category === "thought_level");
  if (effort && thinking?.id && thinking.currentValue !== effort) await select(thinking.id, effort);
}

/**
 * Run one prompt in a throwaway ACP session and return its text. The caller
 * owns the process and deletes the session, so every exit path cleans up once.
 */
export async function generateAcpText(request: AcpTextRequest): Promise<string> {
  const { label, client, options } = request;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("Text generation canceled"));
  const timer = setTimeout(() => controller.abort(new Error(`${label} text generation timed out`)), timeoutMs);
  options?.signal?.addEventListener("abort", cancel, { once: true });
  if (options?.signal?.aborted) cancel();
  const signal = AbortSignal.any([controller.signal, request.lifetime]);
  const createMessage = request.createMessage ?? plainMessage;
  let message = createMessage();
  let sessionId: string | undefined;
  request.onNotification((method, params) => {
    const event = params as { sessionId?: unknown; update?: Record<string, unknown> } | null;
    if (method !== "session/update" || !event?.update || !sessionId || event.sessionId !== sessionId) return;
    if ((event.update._meta as Record<string, unknown> | undefined)?.["opencode/child-session"]) return;
    if (event.update.sessionUpdate === "agent_message_chunk") {
      const chunk = (event.update.content as { text?: unknown } | undefined)?.text;
      if (typeof chunk === "string") message.push(chunk);
    } else if (event.update.sessionUpdate === "tool_call") {
      // Text before a tool call is commentary. The reply is what follows it.
      message = createMessage();
    }
  });
  // Background generation has no interactive approval surface.
  request.onRequest((id, method) => {
    if (method === "session/request_permission") client.respond(id, { outcome: { outcome: "cancelled" } });
    else if (method === "elicitation/create") client.respond(id, { action: "cancel" });
    else client.respondError(id, -32601, `Unhandled ${label} request ${method}`);
  });
  try {
    signal.throwIfAborted();
    sessionId = await request.open(signal);
    const instruction = [options?.system, TEXT_ONLY].filter(Boolean).join("\n\n");
    // The deadline above owns the timeout; the transport's own limit only backs it up.
    const result = await client.sendRequest("session/prompt", {
      sessionId, prompt: [{ type: "text", text: `${instruction}\n\n${request.prompt}` }],
    }, timeoutMs + 5_000, signal) as { stopReason?: string } | undefined;
    if (result?.stopReason !== "end_turn") {
      throw new Error(result?.stopReason === "refusal" ? `${label} refused the request`
        : result?.stopReason === "cancelled" ? `${label} text generation was canceled`
        : `${label} text generation ended before the response was complete`);
    }
    const { content, failure } = message.finish();
    if (failure) throw new Error(failure);
    if (!content) throw new Error(`${label} generated an empty response`);
    return content;
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", cancel);
  }
}
