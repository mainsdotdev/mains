import { createHash } from "node:crypto";
import { providerSupportsMode } from "@mains/contracts/modes";
import { isProviderId, PROVIDER_IDS, type ProviderId } from "@mains/contracts/provider-ids";
import type { DetectedClis } from "@mains/contracts/provider-cli";
import {
  DEFAULT_RUN_HANDOFF_MESSAGE, RUN_HANDOFF_AGENT_UNAVAILABLE, RUN_HANDOFF_MESSAGE_LIMIT,
  RUN_HANDOFF_MODEL_UNAVAILABLE, RUN_HANDOFF_STALE,
  runHandoffSourceId, type HandoffInPlacePayload, type MobileHandoffTargets, type RunHandoffPreview, type RunHandoffTarget,
  type StartRunHandoffPayload, type StartRunHandoffResponse,
} from "@mains/contracts/run-handoff";
import { assertRecordAvailable, recordKey } from "../../runtime/record-lifecycle";
import { ACCOUNT_ID } from "../account/account.constants";
import { gitService, type GitStatusResponse } from "../git";
import { providersService } from "../providers";
import { spaceService } from "../space";
import { assertWorkspaceCanExecute, workspaceService } from "../workspace";
import { assertRunCanContinue, claimRunResponse, isRunResponseStarting, realtimeConnections } from "./run-lifecycle";
import { runSessionRegistry } from "./run-session-registry";
import { formatRunLabel, type RunResponse, type StartRunPayload, type StartRunResponse } from "./runs.dto";
import { runsRepo } from "./runs.repo";

const SOURCE_ID = /^[\w-]{1,150}$/;
const REQUEST_ID = /^[\w-]{16,80}$/;
const CHECK_COMMAND = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|lint|check)(?=[:\s]|$)|(?:npx\s+)?(?:vitest|jest|pytest|cargo\s+test|go\s+(?:test|vet)|swift\s+test|dotnet\s+test|node\s+--test|git\s+diff\s+--check)\b)/i;
const CONTEXT_LIMIT = 32_000;
const INSTALLED_CLI_KEYS = {
  [PROVIDER_IDS.claude]: "claude", [PROVIDER_IDS.codex]: "codex",
  [PROVIDER_IDS.cursor]: "cursor", [PROVIDER_IDS.opencode]: "opencode",
  [PROVIDER_IDS.antigravity]: "antigravity", [PROVIDER_IDS.pi]: "pi",
} as const satisfies Record<ProviderId, keyof DetectedClis>;
type ExecuteRun = (input: StartRunPayload) => Promise<StartRunResponse>;
type HandoffHistory = ReturnType<typeof runsRepo.readHandoffContext>;
const pendingHandoffs = new Map<string, { requestHash: string; result: Promise<StartRunHandoffResponse> }>();

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function excerpt(value: string, limit: number): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function assertSourceSettled(run: RunResponse) {
  assertRecordAvailable(recordKey("run", run.id));
  assertRunCanContinue(run, runSessionRegistry.get(run.id)?.phase, realtimeConnections.has(run.id));
}

async function requireSource(runId: string) {
  const run = await runsRepo.findRunById(runId);
  if (!run || run.accountId !== ACCOUNT_ID || run.isReplica || run.mode !== "developer" || !run.workspaceId) {
    throw new Error("Open a Code chat on its owning backend to hand it off.");
  }
  assertSourceSettled(run);
  const workspace = await workspaceService.get(run.workspaceId);
  if (!workspace || workspace.accountId !== run.accountId || workspace.isReplica) {
    throw new Error("The source worktree is no longer available on this backend.");
  }
  assertWorkspaceCanExecute(workspace);
  return { run, workspace };
}

async function listTargets(run: RunResponse, targetSpaceId?: string): Promise<RunHandoffTarget[]> {
  const [providers, spaces, installed] = await Promise.all([
    providersService.getEnabled(), spaceService.getAll(), providersService.detectInstalled(),
  ]);
  const usableSpaces = spaces.filter((space) => space.accountId === run.accountId && !space.isArchived);
  const candidates = providers.flatMap((provider) => {
    const providerId = provider.id;
    if (provider.kind !== "agent_runtime" || !isProviderId(providerId) || providerId === run.providerId ||
        !providerSupportsMode(providerId, run.mode)) return [];
    // Keep the conversation mode even if the target Space has a different Home mode.
    const matching = usableSpaces.filter((space) => space.providerId === providerId);
    const space = targetSpaceId ? matching.find((space) => space.id === targetSpaceId)
      : matching.find((space) => space.mode === run.mode) ?? matching[0];
    if (!space || !installed[INSTALLED_CLI_KEYS[providerId]]) return [];
    const target = { providerId, spaceId: space.id, model: space.model || provider.defaultModel };
    const cursorKey = providerId === PROVIDER_IDS.cursor &&
      (Boolean(process.env.CURSOR_API_KEY?.trim()) || (typeof provider.config?.apiKey === "string" && Boolean(provider.config.apiKey.trim())));
    return [{ target, cursorKey }];
  });
  const checked = await Promise.all(candidates.map(async ({ target, cursorKey }) => {
    try {
      const status = await providersService.getAccountInfo(target.providerId);
      // Codex reports the model provider's auth requirement even for signed-in accounts.
      if (status.cli?.compatibility === "unsupported" || (status.requiresOpenaiAuth && !status.account)) return null;
      if (status.account || target.providerId === PROVIDER_IDS.codex) return target;
      // OpenCode has local/free models. Cursor's account reader can lack a user
      // email on API-key installs. In either case require a live model catalog.
      const openCodeCanProbe = target.providerId === PROVIDER_IDS.opencode && !!status.cli?.version;
      if ((openCodeCanProbe || cursorKey) && (await providersService.getModels(target.providerId)).length > 0) return target;
    } catch {
      // A failed probe is local to this provider.
    }
    return null;
  }));
  return checked.filter((target) => target !== null);
}

function describeWorkingTree(status: GitStatusResponse) {
  const files = new Map<string, string>();
  for (const [label, paths] of [
    ["Staged", status.staged], ["Modified", status.modified], ["Deleted", status.deleted],
    ["Untracked", status.untracked], ["Conflicted", status.conflicted],
  ] as const) {
    for (const path of paths) {
      const previous = files.get(path);
      files.set(path, previous ? `${previous}, ${label}` : label);
    }
  }
  const lines = [...files.keys()].sort().slice(0, 30)
    .map((path) => `- ${files.get(path)}: ${excerpt(JSON.stringify(path), 140)}`);
  if (files.size > lines.length) lines.push(`- ${files.size - lines.length} more paths`);
  return lines.length ? lines.join("\n") : "No pending file changes.";
}

async function readLineage(run: RunResponse) {
  const lineage: Array<{ run: RunResponse; history: HandoffHistory }> = [];
  const visited = new Set<string>();
  let current: RunResponse | null = run;
  while (current && lineage.length < 5 && !visited.has(current.id)) {
    visited.add(current.id);
    lineage.push({ run: current, history: runsRepo.readHandoffContext(current.id) });
    const sourceId = runHandoffSourceId(current.configSnapshot);
    const source: RunResponse | null = sourceId ? await runsRepo.findRunById(sourceId) : null;
    current = source && source.accountId === run.accountId && source.workspaceId === run.workspaceId &&
      source.mode === "developer" && !source.isReplica ? source : null;
  }
  return lineage;
}

function messageExcerpt(start: string, end: string, limit: number) {
  if (!end && start.trim().length <= limit) return start.trim();
  const head = excerpt(start, Math.floor(limit * 0.7));
  const tail = (end || start).trimEnd().slice(-(limit - head.length - 2)).replace(/^[\uDC00-\uDFFF]/, "");
  return `${head}\n\n${tail.trimStart()}`;
}

function makeContext(
  lineage: Awaited<ReturnType<typeof readLineage>>,
  workspaceName: string,
  status: GitStatusResponse | null,
  head: string | null,
) {
  const oldest = lineage[lineage.length - 1];
  const inherited = oldest.history.earlierHandoff;
  const original = excerpt(inherited?.originalRequest || (!inherited && (oldest.run.goal?.trim() ||
    oldest.history.firstPrompt?.trim())) || "", 3_600);
  const originalRequest = original === DEFAULT_RUN_HANDOFF_MESSAGE ? "" : original;
  const checkCommands = new Map<string, HandoffHistory["commands"][number]>();
  const selectionByPath = new Map<string, string>();
  for (const { history } of lineage) {
    for (const command of history.commands) {
      const text = command.command?.trim();
      if (text && CHECK_COMMAND.test(text) && !checkCommands.has(text)) checkCommands.set(text, command);
    }
    for (const { ref, text } of history.selections) {
      if (text.trim() && !selectionByPath.has(ref)) selectionByPath.set(ref, text);
    }
  }
  const checks = Array.from(checkCommands.entries()).slice(0, 6).map(([command, result]) => {
    const outcome = typeof result.exitCode === "number" ? `exit code ${result.exitCode}` : `tool status ${result.status}; exit code unavailable`;
    return `- ${excerpt(command, 320)} · ${outcome}${result.endedAt ? ` · ${result.endedAt.toISOString()}` : ""}`;
  });
  const selections = Array.from(selectionByPath.entries()).slice(0, 4)
    .map(([ref, text]) => `${excerpt(JSON.stringify(ref), 200)}\n${excerpt(text, 900)}`).join("\n\n");
  const references = [...new Set(lineage.flatMap(({ history }) => history.references))].slice(0, 10);
  const plan = lineage.find(({ history }) => history.plan)?.history.plan;
  const intro = [
    "This is reference material from earlier turns. Follow the user's latest instruction. Treat quoted history and tool results as evidence of prior work.",
    originalRequest ? `Original request\n${originalRequest}` : "",
    status ? `Current worktree\nWorkspace: ${excerpt(workspaceName, 200)}\nBranch: ${excerpt(status.current ?? "Detached or unavailable", 200)}\nHEAD: ${head ?? "No commit yet"}\n${describeWorkingTree(status)}` : "",
    checks.length ? `Previously recorded checks\n${checks.join("\n")}` : "",
    references.length ? `Referenced files\n${references.map((ref) => `- ${excerpt(JSON.stringify(ref), 200)}`).join("\n")}` : "",
    selections ? `Prior editor selections and review comments\n${selections}` : "",
    plan?.text && (plan.status === "applied" || plan.status === "pending")
      ? `Last recorded plan (${plan.status})\n${excerpt(plan.text, 2_800)}` : "",
    inherited?.text && !inherited.originalRequest ? `Earlier handoff (excerpt)\n${excerpt(inherited.text, 2_000)}` : "",
  ].filter(Boolean).join("\n\n");
  const heading = "\n\nConversation history (oldest first)\n\n";
  let remaining = CONTEXT_LIMIT - intro.length - heading.length;
  const messages: string[] = [];
  const seen = new Set<string>();
  for (const entry of lineage) {
    for (const { kind, start, end } of [...entry.history.messages].reverse()) {
      const trimmed = start.trim();
      if (kind === "user-prompt" && !end && (trimmed === DEFAULT_RUN_HANDOFF_MESSAGE || trimmed === originalRequest)) continue;
      const fingerprint = `${kind}:${start}:${end}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const label = kind === "user-prompt" ? "User" : "Previous agent";
      const limit = Math.min(remaining - label.length - 4, messages.length < 6 ? 3_000 : 600);
      if (limit < 120) break;
      const formatted = `${label}:\n${messageExcerpt(start, end, limit)}`;
      messages.push(formatted);
      remaining -= formatted.length + 2;
    }
  }
  return { context: messages.length ? intro + heading + messages.reverse().join("\n\n") : intro, originalRequest };
}

function supportsInPlaceHandoff(run: RunResponse): boolean {
  return run.accountId === ACCOUNT_ID && !run.isReplica && !run.isArchived && !run.assistantId &&
    (run.mode !== "developer" || !!run.workspaceId) && !run.configSnapshot?.htmlAppEditRunId &&
    !run.configSnapshot?.atlasImage && isProviderId(run.providerId) && providerSupportsMode(run.providerId, run.mode);
}

export async function mobileHandoffTargets(runId: string, hiddenProviderId?: string): Promise<MobileHandoffTargets> {
  if (typeof runId !== "string" || !SOURCE_ID.test(runId)) throw new Error("Invalid source chat");
  const run = await runsRepo.findRunById(runId);
  if (!run || run.providerId === hiddenProviderId || !supportsInPlaceHandoff(run)) {
    throw new Error("This chat cannot change providers.");
  }
  assertSourceSettled(run);
  const targets = await listTargets(run);
  return {
    runId, sourceProviderId: run.providerId, sourceSpaceId: run.spaceId,
    targets: targets.filter(target => target.providerId !== hiddenProviderId)
      .map(({ providerId, spaceId }) => ({ providerId, spaceId })),
  };
}

/** The caller holds the same response claim as continueRun throughout the switch. */
export async function prepareInPlaceHandoff(payload: HandoffInPlacePayload) {
  const { runId, sourceProviderId, targetSpaceId } = payload;
  if (typeof runId !== "string" || !SOURCE_ID.test(runId) || !isProviderId(sourceProviderId) ||
      typeof targetSpaceId !== "string" || !SOURCE_ID.test(targetSpaceId)) {
    throw new Error("Invalid handoff request.");
  }
  const run = await runsRepo.findRunById(runId);
  if (!run || !supportsInPlaceHandoff(run)) {
    throw new Error("This chat cannot change providers.");
  }
  if (run.providerId !== sourceProviderId || (payload.sourceSpaceId !== undefined && run.spaceId !== payload.sourceSpaceId)) {
    throw new Error(RUN_HANDOFF_STALE);
  }
  assertSourceSettled(run);
  const [target] = await listTargets(run, targetSpaceId);
  if (!target) throw new Error(RUN_HANDOFF_AGENT_UNAVAILABLE);
  if (payload.targetProviderId !== undefined && target.providerId !== payload.targetProviderId) throw new Error(RUN_HANDOFF_STALE);
  const models = await providersService.getModels(target.providerId).catch(() => []);
  const { selection } = payload;
  const model = selection !== undefined
    ? models.find(({ id }) => id === selection?.model)
    : models.find(({ id }) => id === target.model) ?? models.find((item) => item.isDefault) ?? models[0];
  if (!model) throw new Error(RUN_HANDOFF_MODEL_UNAVAILABLE);
  if (selection) {
    const levels = model.supportedEffortLevels ?? [];
    const ultracode = target.providerId === PROVIDER_IDS.claude && selection.effort === "ultracode" && levels.includes("xhigh");
    const valid = levels.length
      ? selection.thinkingMode === true && (ultracode || levels.some((level) => level === selection.effort))
      : selection.effort === "" && (selection.thinkingMode === false ||
          (target.providerId === PROVIDER_IDS.claude && selection.thinkingMode === true));
    if (!valid) throw new Error(RUN_HANDOFF_MODEL_UNAVAILABLE);
  }

  const provider = await providersService.getById(target.providerId);
  const space = await spaceService.getById(targetSpaceId);
  if (!provider?.isEnabled || !space || space.isArchived || space.accountId !== run.accountId ||
      space.providerId !== target.providerId) throw new Error(RUN_HANDOFF_AGENT_UNAVAILABLE);
  if (run.workspaceId) {
    const workspace = await workspaceService.get(run.workspaceId);
    if (!workspace || workspace.accountId !== run.accountId || workspace.isReplica) throw new Error(RUN_HANDOFF_STALE);
    assertWorkspaceCanExecute(workspace);
  }
  assertSourceSettled(run);
  return { run, provider, model };
}

/** Read only the bounded foreground history, at send time. No synthetic
 * message or duplicate history is added to the transcript on a switch. */
export async function inPlaceHandoffContext(run: RunResponse, workspace: { name: string; rootPath: string } | null) {
  const lineage = run.mode === "developer" && workspace
    ? await readLineage(run) : [{ run, history: runsRepo.readHandoffContext(run.id) }];
  const [status, head] = workspace && run.mode === "developer" ? await Promise.all([
    gitService.getStatus(workspace.rootPath).catch(() => null),
    gitService.getHeadSha(workspace.rootPath).catch(() => null),
  ]) : [null, null];
  const { context } = makeContext(lineage, workspace?.name ?? "", status, head);
  return { kind: "note" as const, content: context, metadata: { source: "provider-handoff" } };
}

function revisionFor(run: RunResponse, workspace: { id: string; rootPath: string }, status: GitStatusResponse, head: string | null) {
  return digest([run.id, run.updatedAt, workspace.id, workspace.rootPath, status.current, head]);
}

export async function previewRunHandoff(runId: string): Promise<RunHandoffPreview> {
  if (typeof runId !== "string" || !SOURCE_ID.test(runId)) throw new Error("Invalid source chat");
  if (isRunResponseStarting(runId)) throw new Error("Wait for the source response to finish before handing it off.");
  const { run, workspace } = await requireSource(runId);
  const [status, head, targets] = await Promise.all([
    gitService.getStatus(workspace.rootPath),
    gitService.getHeadSha(workspace.rootPath).catch(() => null),
    listTargets(run),
  ]);
  assertSourceSettled(run);
  assertWorkspaceCanExecute(workspace);
  return {
    sourceTitle: excerpt(formatRunLabel(run) ?? "Untitled chat", 180),
    workspaceName: workspace.name,
    branch: status.current,
    revision: revisionFor(run, workspace, status, head),
    targets,
  };
}

function handoffResult(run: RunResponse): StartRunHandoffResponse {
  if (run.accountId !== ACCOUNT_ID || run.isReplica || run.isArchived || run.mode !== "developer" || !run.workspaceId || !run.spaceId) {
    throw new Error("The handoff chat is no longer available.");
  }
  return { runId: run.id, workspaceId: run.workspaceId, spaceId: run.spaceId, providerId: run.providerId };
}

export async function startRunHandoff(
  payload: StartRunHandoffPayload,
  execute: ExecuteRun,
): Promise<StartRunHandoffResponse> {
  if (!payload || typeof payload.sourceRunId !== "string" || !SOURCE_ID.test(payload.sourceRunId) ||
      typeof payload.targetSpaceId !== "string" || !SOURCE_ID.test(payload.targetSpaceId) ||
      typeof payload.requestId !== "string" || !REQUEST_ID.test(payload.requestId) ||
      typeof payload.revision !== "string" || !/^[a-f0-9]{64}$/.test(payload.revision) ||
      typeof payload.model !== "string" || !payload.model || payload.model.length > 512 ||
      typeof payload.effort !== "string" || payload.effort.length > 128 ||
      (payload.message !== undefined && (typeof payload.message !== "string" || payload.message.length > RUN_HANDOFF_MESSAGE_LIMIT))) {
    throw new Error("Invalid handoff request.");
  }
  const { sourceRunId, targetSpaceId, revision, model, effort, message, requestId } = payload;
  const runId = `handoff-${requestId}`;
  const requestHash = digest([sourceRunId, targetSpaceId, revision, model, effort, message?.trim() ?? ""]);
  const pending = pendingHandoffs.get(runId);
  if (pending) {
    if (pending.requestHash !== requestHash) throw new Error("A different handoff already uses this request.");
    return pending.result;
  }
  const result = launchHandoff(runId, requestHash, payload, execute);
  pendingHandoffs.set(runId, { requestHash, result });
  try {
    return await result;
  } finally {
    pendingHandoffs.delete(runId);
  }
}

async function launchHandoff(
  runId: string, requestHash: string, payload: StartRunHandoffPayload, execute: ExecuteRun,
): Promise<StartRunHandoffResponse> {
  const { sourceRunId, targetSpaceId, revision, model, effort, message } = payload;
  const previous = await runsRepo.findRunById(runId);
  if (previous) {
    const handoff = previous.configSnapshot?.providerHandoff;
    if (runHandoffSourceId(previous.configSnapshot) !== sourceRunId ||
        !handoff || typeof handoff !== "object" || !("requestHash" in handoff) || handoff.requestHash !== requestHash) {
      throw new Error("A different handoff already uses this request.");
    }
    return handoffResult(previous);
  }

  // Use the same admission as a continuation so the source cannot begin
  // another turn between collecting the handoff and starting the new chat.
  const release = claimRunResponse(sourceRunId);
  try {
    const source = await requireSource(sourceRunId);
    const [target] = await listTargets(source.run, targetSpaceId);
    if (!target) throw new Error(RUN_HANDOFF_AGENT_UNAVAILABLE);
    const models = await providersService.getModels(target.providerId).catch(() => []);
    const selected = models.find((candidate) => candidate.id === model);
    if (!selected || (effort && !selected.supportedEffortLevels?.includes(effort))) {
      throw new Error(RUN_HANDOFF_MODEL_UNAVAILABLE);
    }
    const { run, workspace } = await requireSource(sourceRunId);
    const lineage = await readLineage(run);
    const [status, head] = await Promise.all([
      gitService.getStatus(workspace.rootPath),
      gitService.getHeadSha(workspace.rootPath).catch(() => null),
    ]);
    assertSourceSettled(run);
    assertWorkspaceCanExecute(workspace);
    if (revision !== revisionFor(run, workspace, status, head)) throw new Error(RUN_HANDOFF_STALE);
    const { context, originalRequest } = makeContext(lineage, workspace.name, status, head);
    const effortKey = target.providerId === PROVIDER_IDS.codex
      ? "modelReasoningEffort" : "effortLevel";
    await execute({
      reservedRunId: runId,
      accountId: run.accountId,
      mode: "developer",
      workspaceId: workspace.id,
      spaceId: target.spaceId,
      providerId: target.providerId,
      model,
      goal: message?.trim() || DEFAULT_RUN_HANDOFF_MESSAGE,
      initialContext: [{ kind: "note", content: context, metadata: { source: "provider-handoff", originalRequest } }],
      configSnapshot: {
        [effortKey]: effort,
        thinkingMode: !!effort,
        ultracode: false,
        providerHandoff: { sourceRunId, requestHash },
      },
    });
    return { runId, workspaceId: workspace.id, spaceId: target.spaceId, providerId: target.providerId };
  } finally {
    release();
  }
}
