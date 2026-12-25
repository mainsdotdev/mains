import type { ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import { providerProcessPath } from "../../providers.utils";
import { killProviderProcess, spawnProvider } from "../provider-process";

export interface PiModel {
  id: string;
  name: string;
  provider: string;
  contextWindow: number;
  reasoning: boolean;
  input: string[];
}

export interface PiState {
  sessionId: string;
  sessionFile?: string;
  messageCount: number;
  model?: PiModel;
}

interface Content {
  type: string;
  text?: string;
}

export type PiEvent =
  | { type: "message_update"; assistantMessageEvent: { type: string; delta?: string } }
  | { type: "message_end"; message: {
      role: string;
      content: Content[];
      stopReason: string;
      errorMessage?: string;
      usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total: number } };
    } }
  | { type: "tool_execution_start"; toolName: string; toolCallId: string; args: Record<string, unknown> }
  | { type: "tool_execution_end"; toolName: string; toolCallId: string; result: { content: Content[] }; isError: boolean }
  | { type: "agent_settled"; aborted: boolean }
  | { type: "extension_error"; error: string }
  | { type: "extension_ui_request"; id: string; method: string; title?: string; message?: string };

type PiRecord = PiEvent | { type: "response"; id: string; success: boolean; data?: unknown; error?: string };

// Pi frames on LF only. Unicode line separators are valid inside JSON strings.
async function* readRecords(stream: Readable): AsyncGenerator<PiRecord> {
  let buffer = "";
  for await (const chunk of stream.setEncoding("utf8")) {
    buffer += chunk;
    let start = 0;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n", start)) {
      const line = buffer.slice(start, end);
      start = end + 1;
      if (line.trim()) yield JSON.parse(line);
    }
    buffer = buffer.slice(start);
    if (buffer.length > 64 * 1024 * 1024) throw new Error("Pi RPC record exceeds 64 MiB.");
  }
}

/** A rejected command leaves the RPC stream usable for other models. */
export class PiCommandError extends Error {
  constructor(readonly command: string, message: string) { super(message); }
}

/** A single session and one outstanding command. Dialogs share the event stream. */
export class PiRpc {
  private readonly child: ChildProcess;
  private readonly records: AsyncGenerator<PiRecord>;
  private readonly closed: Promise<void>;
  private closing?: Promise<void>;
  private error?: Error;
  private nextId = 0;
  private stderr = "";
  private readonly lifetime = new AbortController();
  get signal() { return this.lifetime.signal; }

  constructor(binary: string, cwd: string, args: string[]) {
    // --no-approve skips Pi's project trust prompt and ignores trust-gated
    // project resources. The explicitly loaded Mains extension gates tools.
    this.child = spawnProvider(binary, [
      "--mode", "rpc", "--no-approve", "--no-extensions", "--no-mcp",
      "--no-skills", "--no-prompt-templates", "--no-themes", ...args,
    ], { cwd, env: { ...process.env, PATH: providerProcessPath(binary) }, stdio: "pipe" });
    this.records = readRecords(this.child.stdout!);
    this.closed = new Promise(resolve => {
      this.child.once("close", () => {
        this.lifetime.abort();
        resolve();
      });
    });
    this.child.once("exit", () => this.lifetime.abort());
    this.child.stderr!.setEncoding("utf8").on("data", data => {
      this.stderr = (this.stderr + data).slice(-1500);
    });
    for (const stream of [this.child, this.child.stdin!, this.child.stderr!, this.child.stdout!]) {
      stream.on("error", (error: Error) => {
        this.error ??= error;
        void this.stop();
      });
    }
  }

  private write(record: object) {
    if (this.signal.aborted) throw this.error ?? new Error("Pi has stopped.");
    this.child.stdin!.write(JSON.stringify(record) + "\n");
  }

  reply(id: string, response: { confirmed: boolean } | { value: string } | { cancelled: true }) {
    this.write({ type: "extension_ui_response", id, ...response });
  }

  async next(): Promise<PiRecord> {
    const record = await this.records.next();
    if (record.done) throw this.error ?? new Error(this.stderr.trim() || "Pi exited before completing the request.");
    if (record.value.type === "extension_error") throw new Error("Pi extension failed: " + record.value.error);
    return record.value;
  }

  async command<T>(type: string, args: object = {}, onEvent?: (event: PiEvent) => Promise<void>): Promise<T> {
    const id = String(++this.nextId);
    this.write({ id, type, ...args });
    const timer = setTimeout(() => {
      this.error = new Error("Pi did not respond to " + type);
      void this.stop();
    }, 25_000);
    try {
      while (true) {
        const record = await this.next();
        if (record.type !== "response") {
          await onEvent?.(record);
          continue;
        }
        if (record.id !== id) throw new Error("Unexpected Pi RPC response.");
        if (!record.success) throw new PiCommandError(type, record.error || "Pi rejected " + type);
        return record.data as T;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  stop(abort = false): Promise<void> {
    if (this.closing) return this.closing;
    const force = setTimeout(() => killProviderProcess(this.child), 2000);
    this.closing = this.closed.finally(() => clearTimeout(force));
    this.lifetime.abort();
    if (this.child.stdin?.writable) {
      this.child.stdin.end(abort ? '{"type":"abort"}\n' : undefined);
    }
    return this.closing;
  }
}
