import { WsTransport as WireTransport, type WsTransportOptions } from "@mains/contracts/ws-client";
import { CHANNELS } from "@mains/contracts/channels";
import { PR_MEDIA_CREATE_TIMEOUT_MS } from "@mains/contracts/pr-attachments";
import { CODEX_CONNECTION_CHECK_TIMEOUT_MS } from "@mains/contracts/codex-connection";
import { CONVERSATION_SHARE_CREATE_TIMEOUT_MS } from "@mains/contracts/conversation-share";
import { TEXT_GENERATION_TIMEOUT_MS } from "@mains/contracts/text-generation";
import type { Transport } from "./types";

export type { WebSocketLike, WsTransportOptions } from "@mains/contracts/ws-client";

/** Reading the diff, starting the CLI and, for a commit or PR, the Git work around the generated text. */
const TEXT_GENERATION_MARGIN_MS = 60_000;
/** A commit or PR with a blank message writes it within the same request. */
const TEXT_REQUEST_TIMEOUT_MS: Partial<Record<string, number>> = {
  [CHANNELS.gitFlow.generateCommitMessage]: TEXT_GENERATION_TIMEOUT_MS.commit + TEXT_GENERATION_MARGIN_MS,
  [CHANNELS.gitFlow.commit]: TEXT_GENERATION_TIMEOUT_MS.commit + TEXT_GENERATION_MARGIN_MS,
  [CHANNELS.gitFlow.generatePrBody]: TEXT_GENERATION_TIMEOUT_MS.pullRequest + TEXT_GENERATION_MARGIN_MS,
  [CHANNELS.gitFlow.createPr]: TEXT_GENERATION_TIMEOUT_MS.pullRequest + TEXT_GENERATION_MARGIN_MS,
};

/** Desktop policy for long operations; wire lifecycle is shared with mobile. */
export class WsTransport extends WireTransport implements Transport {
  private readonly defaultInvokeTimeoutMs: number;

  constructor(url: string, options: WsTransportOptions = {}) {
    super(url, { maxMessageChars: Infinity, ...options });
    this.defaultInvokeTimeoutMs = options.invokeTimeoutMs ?? 30_000;
  }

  override invoke(channel: string, args: unknown[] = []) {
    const hasPrMedia = channel === CHANNELS.gitFlow.createPr &&
      Array.isArray((args[0] as { attachmentIds?: unknown } | undefined)?.attachmentIds) &&
      ((args[0] as { attachmentIds: unknown[] }).attachmentIds.length > 0);
    const intake = channel === CHANNELS.workspace.createFromSource
      ? (args[0] as { source?: { kind?: unknown } } | undefined)?.source?.kind : undefined;
    const minimumTimeout = hasPrMedia ? PR_MEDIA_CREATE_TIMEOUT_MS
      : channel === CHANNELS.runs.createShare ? CONVERSATION_SHARE_CREATE_TIMEOUT_MS
      : channel === CHANNELS.providers.testCodexConnection ? CODEX_CONNECTION_CHECK_TIMEOUT_MS
      : TEXT_REQUEST_TIMEOUT_MS[channel] ?? 0;
    // Chat worktrees wait for the project's setup script before launching.
    const timeoutMs = intake === "clone" || intake === "chat-worktree" ? 0 : this.defaultInvokeTimeoutMs > 0
      ? Math.max(this.defaultInvokeTimeoutMs, minimumTimeout) : this.defaultInvokeTimeoutMs;
    return super.invoke(channel, args, { timeoutMs });
  }
}
