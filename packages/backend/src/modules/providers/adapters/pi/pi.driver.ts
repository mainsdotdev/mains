import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_PI_PERMISSION_MODE } from "@mains/contracts/run-settings";
import type {
  AccountInfo, AcquiredSession, CliUpdateResult, DriverOutcome, GenerateTextOptions, ModelInfo, PiAdapterConfig,
  ProviderDriver, WorkRunContinueRequest, WorkRunEventHandler, WorkRunRequest,
} from "../../../../../shared/adapter.types";
import { createAsyncResourceLifecycle } from "../../../../runtime/async-resource-lifecycle";
import { managedPiSessionDir } from "../../../runs/run-execution";
import { runsRepo } from "../../../runs/runs.repo";
import { findPiBinaryPath, providerLoginCommand, providerProcessPath } from "../../providers.utils";
import { buildAcpPrompt, splitAcpImageAttachments, type AcpImageBlock } from "../acp/acp-prompt";
import { adoptConfig } from "../adapter.shared";
import { spawnProvider } from "../provider-process";
import { projectPiTurn } from "./pi-events";
import { defaultPiModel, modelKey, piModelCatalog, selectModel, selectTextModel, setLightPiThinkingLevel, setPiThinkingLevel } from "./pi-models";
import { PiRpc, type PiEvent, type PiModel, type PiState } from "./pi-rpc";
import { handlePiDialog, piTools, READY } from "./pi-tools";

interface PiSession {
  rpc: PiRpc;
  directory: string;
  model: string;
  images: AcpImageBlock[];
  context: { runId: string; workspaceId: string | null; rootPath: string };
  enabled: ReturnType<typeof piTools>;
}

const TEXT_ONLY = "Follow the user's instructions exactly and output only the requested text.";
const missingSession = "The Pi session is unavailable. Start a new chat to continue.";

async function savedSession(runId: string) {
  const id = (await runsRepo.findRunById(runId))?.sessionId;
  if (!id) return null;
  const directory = managedPiSessionDir(runId);
  const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const matches = files.filter(entry => entry.isFile() && entry.name.endsWith("_" + id + ".jsonl"));
  return matches.length === 1 ? { id, file: path.join(directory, matches[0].name) } : null;
}

async function execute(
  session: PiSession, prompt: string, onEvent: WorkRunEventHandler, signal: AbortSignal,
): Promise<DriverOutcome> {
  const { rpc, model, images, context, enabled } = session;
  const project = projectPiTurn(model, onEvent);
  let outcome: DriverOutcome | undefined;
  async function receive(record: PiEvent) {
    signal.throwIfAborted();
    if (record.type === "extension_ui_request") {
      await handlePiDialog(rpc, record, context, enabled);
    } else {
      outcome ??= await project(record);
    }
  }
  const abort = () => { void rpc.stop(true); };
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const response = await rpc.command<{ disposition: string }>("prompt", { message: prompt, images }, receive);
    if (response?.disposition !== "started") throw new Error("Pi did not start the requested turn.");
    // agent_end can precede automatic retries or compaction. Only agent_settled is final.
    while (!outcome) {
      const record = await rpc.next();
      if (record.type !== "response") await receive(record);
    }
    return outcome;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function createPiDriver(initial: PiAdapterConfig = {}): ProviderDriver {
  const config = { ...initial };
  const processes = new Set<PiRpc>();
  const lifetime = new AbortController();

  function binary() {
    const executable = config.binary?.trim() || findPiBinaryPath();
    if (!executable) throw new Error("Install the Pi CLI and configure a model in Settings → Pi.");
    return executable;
  }

  function start(cwd: string, args: string[]) {
    lifetime.signal.throwIfAborted();
    const rpc = new PiRpc(binary(), cwd, args);
    processes.add(rpc);
    return rpc;
  }

  async function close(rpc: PiRpc, directory?: string) {
    await rpc.stop();
    processes.delete(rpc);
    if (directory) await rm(directory, { recursive: true, force: true });
  }

  function control(args: string[], timeout: number): Promise<CliUpdateResult> {
    lifetime.signal.throwIfAborted();
    const executable = binary();
    return new Promise((resolve, reject) => {
      const proc = spawnProvider(executable, args, {
        cwd: os.tmpdir(), stdio: ["ignore", "pipe", "pipe"], timeout, signal: lifetime.signal,
        env: { ...process.env, PATH: providerProcessPath(executable) },
      });
      let output = "";
      const append = (chunk: string) => { output = (output + chunk).slice(-4000); };
      proc.stdout!.setEncoding("utf8").on("data", append);
      proc.stderr!.setEncoding("utf8").on("data", append);
      proc.once("error", reject);
      proc.once("close", code => resolve({ success: code === 0, output: output.trim() }));
    });
  }

  const catalog = createAsyncResourceLifecycle<{ models: ModelInfo[]; account: AccountInfo }>({
    inFlightOnly: true,
    async load(key, context) {
      const version = await control(["--version"], 10_000);
      context.assertCurrent();
      const rpc = start(os.tmpdir(), ["--no-session", "--no-tools", "--no-context-files"]);
      const cancel = () => { void rpc.stop(); };
      context.signal.addEventListener("abort", cancel, { once: true });
      try {
        const state = await rpc.command<PiState>("get_state");
        const { models } = await rpc.command<{ models: PiModel[] }>("get_available_models");
        const preferred = defaultPiModel(models, config.defaultModel, state.model);
        const providers = [...new Set(models.map(model => model.provider))];
        return {
          account: {
            account: providers.length ? { type: "pi", providers } : null,
            requiresOpenaiAuth: false,
            cli: {
              version: version.output.match(/\d+\.\d+\.\d+/)?.[0] ?? null,
              channel: null, outdated: false, source: "configured", updateMethod: "cli",
              authLoginCommand: providerLoginCommand(binary(), []),
            },
          },
          models: key === "models" ? await piModelCatalog(rpc, models, preferred) : [],
        };
      } finally {
        context.signal.removeEventListener("abort", cancel);
        await close(rpc);
      }
    },
  });

  async function acquire(request: WorkRunRequest | WorkRunContinueRequest): Promise<AcquiredSession> {
    if (!request.execution.cwd || (request.mode && request.mode !== "developer")) {
      throw new Error("Pi requires a Code workspace.");
    }
    const cwd = path.resolve(request.execution.cwd);
    const resume = "message" in request;
    const saved = resume ? await savedSession(request.runId) : null;
    if (resume && !saved) throw new Error(missingSession);
    const sessionId = saved?.id ?? randomUUID();
    const sessions = managedPiSessionDir(request.runId);
    const permissionMode = request.configSnapshot?.permissionMode ?? config.permissionMode ?? DEFAULT_PI_PERMISSION_MODE;
    if (permissionMode !== "default" && permissionMode !== "full-access") {
      throw new Error("Unknown Pi permission mode.");
    }
    const enabled = piTools(request.toolPolicy, permissionMode);
    const directory = await mkdtemp(path.join(os.tmpdir(), "mains-pi-"));
    let rpc: PiRpc | undefined;
    try {
      const extension = path.join(directory, "mains.mjs");
      await writeFile(extension, enabled.source, { mode: 0o600 });
      await mkdir(sessions, { recursive: true, mode: 0o700 });
      rpc = start(cwd, [
        "--session-dir", sessions, ...(saved ? ["--session", saved.file] : ["--session-id", sessionId]),
        "--extension", extension,
        ...(enabled.names.length ? ["--tools", enabled.names.join(",")] : ["--no-tools"]),
      ]);
      let ready = false;
      const state = await rpc.command<PiState>("get_state", {}, async (event) => {
        if (event.type === "extension_ui_request" && event.method === "notify" && event.message === READY) ready = true;
      });
      if (!ready) throw new Error("Pi did not load the Mains approval extension. Check your Pi CLI version.");
      if (state.sessionId !== sessionId || !state.sessionFile || (saved && !state.messageCount)) throw new Error(missingSession);
      const selected = await selectModel(rpc, state.model, request.model || (resume ? undefined : config.defaultModel));
      const model = modelKey(selected);
      await setPiThinkingLevel(rpc, model, request.configSnapshot?.effortLevel ?? config.effortLevel);
      const { images, files } = await splitAcpImageAttachments(request.attachments, selected.input.includes("image"), rpc.signal);
      const context = { runId: request.runId, workspaceId: request.execution.workspaceId, rootPath: cwd };
      return {
        sessionId, model,
        session: { rpc, directory, model, images, context, enabled } satisfies PiSession,
        prompt: buildAcpPrompt(resume ? request.message : request.goal, {
          ...request, cwd, attachments: files,
          extraInstructions: [request.systemPrompt, request.extraInstructions].filter(Boolean).join("\n\n"),
        }),
      };
    } catch (error) {
      if (rpc) await close(rpc, directory);
      else await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  /** One reply from a process that saves no session and has no tools or project files. */
  async function generateText(prompt: string, options: GenerateTextOptions = {}): Promise<string> {
    options.signal?.throwIfAborted();
    const directory = await mkdtemp(path.join(os.tmpdir(), "mains-pi-gen-"));
    let rpc: PiRpc | undefined;
    let interrupted: Error | undefined;
    const interrupt = (reason: Error) => { interrupted ??= reason; void rpc?.stop(true); };
    const cancel = () => interrupt(new Error("Text generation canceled"));
    const timer = setTimeout(() => interrupt(new Error("Pi text generation timed out")), options.timeoutMs ?? 30_000);
    options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      rpc = start(directory, ["--no-session", "--no-tools", "--no-context-files", "--system-prompt", TEXT_ONLY]);
      const state = await rpc.command<PiState>("get_state");
      const model = modelKey(await selectTextModel(rpc, state.model, options.model, config.defaultModel));
      if (options.effort) await setPiThinkingLevel(rpc, model, options.effort);
      else await setLightPiThinkingLevel(rpc);
      let text = "";
      const project = projectPiTurn(model, event => {
        if (event.type === "artifact" && !event.ephemeral) text = event.content ?? "";
      });
      let outcome: DriverOutcome | undefined;
      const receive = async (event: PiEvent) => { outcome ??= await project(event); };
      const message = [options.system, prompt].filter(Boolean).join("\n\n");
      const response = await rpc.command<{ disposition: string }>("prompt", { message, images: [] }, receive);
      if (response?.disposition !== "started") throw new Error("Pi did not start the text generation.");
      while (!outcome) {
        const record = await rpc.next();
        if (record.type !== "response") await receive(record);
      }
      if (outcome.status !== "succeeded") throw new Error(outcome.summary || "Pi did not complete the text generation.");
      if (!text.trim()) throw new Error("Pi generated an empty response");
      return text.trim();
    } catch (error) {
      throw interrupted ?? error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
      if (rpc) await close(rpc, directory);
      else await rm(directory, { recursive: true, force: true });
    }
  }

  return {
    generateText,
    createSession: acquire,
    resumeSession: acquire,
    async canResumeSession(runId) { return !!(await savedSession(runId)); },
    async deleteSession(runId) {
      const saved = await savedSession(runId);
      if (saved) await rm(saved.file, { force: true });
    },
    executePrompt(session, prompt, onEvent, signal) {
      return execute(session as PiSession, prompt, onEvent, signal);
    },
    async cleanup(session) {
      const { rpc, directory } = session as PiSession;
      await close(rpc, directory);
    },
    async listModels() { return (await catalog.read("models")).value.models; },
    async getAccountInfo() { return (await catalog.read()).value.account; },
    updateConfig(next) { adoptConfig(config, next as PiAdapterConfig); },
    invalidateCatalogs() { catalog.invalidate(); },
    updateCli() { return control(["update", "self"], 120_000); },
    async shutdown() {
      lifetime.abort();
      catalog.dispose();
      await Promise.all([...processes].map(rpc => rpc.stop(true)));
    },
  };
}
