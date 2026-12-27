import { prepareAssistantMentions, withAssistantMentionFiles, annotateAssistantTaskPrompts } from "../assistants";
import { assistantsService } from "../assistants/assistants.service";
import { assertNoPlanDecisionPatch, PLAN_EXIT_SETTINGS } from "@mains/contracts/plan-decision";
import { assertPlanContinuationCurrent, decidePlan } from "./plan-decision-lifecycle";
import type { PlanDecisionPayload } from "@mains/contracts/plan-decision";
import { retireAnswer } from "./async-answer-lifecycle";
import { runGitOperation } from "../../runtime/git-operation-lifecycle";
import { awaitResourceResult } from "../../runtime/async-resource-lifecycle";
import { runTurnUndo } from "./run-turn-changes-lifecycle";
import { assertOwnedRecord, bridgeService } from "../bridge";
import { maintainConversationShares } from "./run-share.service";
import { ACCOUNT_ID } from "../account/account.constants";
import { ANTIGRAVITY_ARTIFACT_DIRECTORY, type ResolveArtifactPathPayload } from "@mains/contracts/runs";
import { CHANNELS } from "@mains/contracts/channels";
import { HTML_APP_ARTIFACT_SOURCE, HTML_APP_MAX_BYTES, htmlAppUpdateTarget, isHtmlAppRevision, type HtmlAppEditorId, type HtmlAppUpdateTarget, type PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import { RUN_INPUT_ERRORS, supportsProviderSteering } from "@mains/contracts/run-input";
import { conversationSettingsFrom, type ConversationSettings } from "@mains/contracts/run-settings";
import type {
  CreateRealtimeConversationPayload,
  CreateRealtimeConversationResponse,
  RunRealtimeStartPayload,
  RunRealtimeStopPayload,
  RunRealtimeEvent,
  VoiceTaskLink,
} from "@mains/contracts/realtime";
import { assertSideChatAvailable, readOnlySettings, sideChatContext, sideChatTools } from "./run-side-chat";
import { insertRunInputArtifact } from "./run-input-artifact";
import { assertRunCanContinue, canSteerRun, claimRunResponse, isRunResponseStarting, realtimeConnections, startingRunResponseIds } from "./run-lifecycle";
import { answerAsyncQuestions, assertAsyncQuestionCanReply, assertAsyncQuestionDecisionCurrent, dismissAsyncQuestions } from "./run-async-questions";
import type { AnswerAsyncQuestionsPayload, DismissAsyncQuestionsPayload } from "@mains/contracts/async-questions";
import { providerTurnLineageMetadata } from "../../../shared/provider-turn-lineage";
import { turnUndoOwnershipError } from "../../../shared/turn-change-ownership";
import {
  createVoiceTaskCoordinator,
  VOICE_COORDINATOR_INSTRUCTIONS,
} from "./voice-task-coordinator";
import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { getBackendRuntime } from "../../runtime/backend-runtime";

import { isProviderId, LEGACY_COPILOT_PROVIDER_ID, PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { textGenerationChoice } from "@mains/contracts/text-generation";
import { fallbackTitle, type AutomaticTitleSource } from "./automatic-titles";
import { runsRepo } from "./runs.repo";
import { mobileHistoryLimits, validateHistoryContentRequest, validateHistoryRequest } from "./run-history";
import { describeRunOutput, readRunOutputChunk, validateOutputReference } from "./run-output-files";
import type { ListRunOutputsPayload, ReadRunOutputPayload, RunOutputsPage } from "@mains/contracts/run-outputs";
import type { ReadRunHistoryContentPayload, ReadRunHistoryPayload } from "@mains/contracts/runs";
import { providersService } from "../providers";
import type { ProviderResponse } from "../providers/providers.dto";
import { generateChatTitle } from "../providers/text-tasks";
import { collectionsService } from "../collections";
import { projectsService } from "../projects";
import { workspaceService, assertWorkspaceCanExecute, attachWorktreeLog } from "../workspace";
import { gitService } from "../git";
import { spaceService } from "../space";
import { appSettingsService } from "../appSettings";
import {
  DEFAULT_MODE_ID,
  isModeId,
  providerSupportsMode,
  type ModeId,
} from "@mains/contracts/modes";
import type {
  ArtifactImage,
  AttachmentFile,
  ReadArtifactImagePayload,
  ReadAttachmentImagePayload,
  ResolveAttachmentPathPayload,
  ReadRunTextFilePayload,
  RunOutputFile,
  RunTextFile,
  RunSteerPayload,
  RunCompactContextPayload,
  RunTarget,
  RunSteerResponse,
  RunInputStatusPayload,
} from "@mains/contracts/runs";
import {
  composeConfigSnapshot,
  composeExtraInstructions,
  composeToolPolicy,
} from "../../../shared/mode-harness";
import {
  createWorkAdapter,
  getWorkAdapter,
  emitUserPromptArtifact,
  type WorkRunContextItem,
  type WorkRunAdapter,
  type WorkRunEvent,
} from "../providers/adapters";
import type { WorkRunRequest, WorkRunResult } from "../../../shared/adapter.types";
import {
  createRunSession,
  type RunSession,
  type RunSessionResult,
} from "./run-session";
import {
  managedPiSessionDir,
  managedRunDir,
  managedRunImageDir,
  removeManagedRunDir,
  resolveRunExecution,
} from "./run-execution";
import { HTML_APP_EDIT_ENTRY, HTML_APP_EDIT_INSTRUCTIONS, readHtmlAppEdit, stageHtmlAppEdit } from "./run-html-app-edit";
import {
  buildCollectionSourceInstructions,
  syncCollectionSourceDirectory,
} from "./run-collection-sources";
import { sanitizeRunAttachments } from "./run-attachments";
import {
  listRunAttachmentFiles,
  listRunAttachmentRecords,
  prepareRunAttachments,
  pruneUnreferencedAttachments,
  resolveRunAttachment,
} from "./run-attachment-storage";
import { readAttachmentImage } from "./run-attachment-images";
import { describeAttachmentFile, readAttachmentChunk } from "./run-attachment-download";
import {
  resolveConversationSettings,
  validateConversationSettings,
} from "./conversation-settings";
import { resolveAtlasPageContext } from "./run-atlas-page";
import { CHAT_MENTION_SOURCE, type MentionableChatsQuery } from "@mains/contracts/chat-mentions";
import { listMentionableChats, prepareChatMentions, readMentionedChat, type ReadChatInput } from "./run-chat-mentions";
import { emit } from "../../ipc-kit";
import { runSessionRegistry } from "./run-session-registry";
import { runQueueProjections } from "./run-queue-projection";
import { inPlaceHandoffContext, prepareInPlaceHandoff, previewRunHandoff, startRunHandoff } from "./run-handoff";
import { formatRunLabel } from "./runs.dto";
import { RUN_HANDOFF_STALE, type HandoffInPlacePayload, type StartRunHandoffPayload } from "@mains/contracts/run-handoff";
import { assertRecordAvailable, finishRecordDeletion, isRecordTransitioning, recordKey, transitionRecord } from "../../runtime/record-lifecycle";
import { restoreRecordStorage, stageRecordStorage } from "../../runtime/record-storage";
import { listPendingApprovals } from "./user-input-broker";
import { withImageContentHashes } from "./run-image-content-hashes";
import { deliverableReplies, projectRunDeliverables } from "./run-deliverables";
import { resolveOutputFilePath } from "./run-output-references";
import { OUTPUT_FILE_MAX_BYTES, OUTPUT_DOCUMENT_TYPES, OUTPUT_IMAGE_EXTENSIONS, TEXT_PREVIEW_MAX_BYTES, outputMediaMimeType, type OutputRole } from "@mains/contracts/output-files";
import type {
  CreateRunPayload,
  UpdateRunPayload,
  RunResponse,
  ArchivedRunResponse,
  ActiveRunResponse,
  RecentRunResponse,
  RunExperienceOptions,
  WorkspaceRunListOptions,
  CreateRunContextPayload,
  RunContextResponse,
  CreateRunArtifactPayload,
  RunArtifactResponse,
  CreateToolCallPayload,
  UpdateToolCallPayload,
  ToolCallResponse,
  RunStatus,
  StartRunPayload,
  StartRunResponse,
  StartRunContextItem,
  ContinueRunPayload,
  ContinueRunResponse,
  ForkRunPayload,
  ForkRunResponse,
  MoveRunToCollectionPayload,
  SetRunPinnedPayload,
  ReviewRunPayload,
  RunDetailsResponse,
  RunTurnResponse,
  RunTurnChangesSummary,
  RunTurnChangesDiffResponse,
} from "./runs.dto";

/** Longest side an image artifact is sent at — more than any phone shows. */
const ARTIFACT_IMAGE_MAX_SIDE = 1600;
/** Node hosts send original bytes; Codex image generation can return up to 32 MiB. */
const ARTIFACT_IMAGE_RAW_LIMIT = 32 * 1024 * 1024;
/** Keep one document response comfortably below the WebSocket message ceiling. */
const RUN_TEXT_FILE_MAX_BYTES = TEXT_PREVIEW_MAX_BYTES;
/** A basename fallback is bounded so one malformed run directory cannot stall the host. */
const RUN_TEXT_SEARCH_MAX_ENTRIES = 10_000;
const RUN_TEXT_SEARCH_MAX_DEPTH = 12;
const RUN_TEXT_SEARCH_EXCLUDES = new Set([".git", "node_modules"]);
const MAX_ADDITIONAL_DIRECTORIES = 20;

/** Resolve grants on the host before they reach either provider runtime. */
function normalizeAdditionalDirectories(
  snapshot: Record<string, unknown> | null,
  providerId: string,
): Record<string, unknown> | null {
  if (!snapshot || !("additionalDirectories" in snapshot)) return snapshot;
  const input = snapshot.additionalDirectories;
  if (providerId !== PROVIDER_IDS.claude && providerId !== PROVIDER_IDS.codex) {
    // Older composers sent [] for every provider. No directories means no
    // grant; drop the unsupported field while preserving the other settings.
    if (Array.isArray(input) && input.length === 0) {
      const { additionalDirectories: _directories, ...remaining } = snapshot;
      return remaining;
    }
    throw new Error(
      "Additional directories are supported by Claude and Codex only",
    );
  }
  if (!Array.isArray(input) || input.length > MAX_ADDITIONAL_DIRECTORIES) {
    throw new Error(
      `Choose at most ${MAX_ADDITIONAL_DIRECTORIES} additional directories`,
    );
  }
  const resolved = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string" || !path.isAbsolute(value)) {
      throw new Error("Additional directory paths must be absolute");
    }
    let realPath: string;
    try {
      realPath = fs.realpathSync(value);
      if (!fs.statSync(realPath).isDirectory()) {
        throw new Error("not a directory");
      }
    } catch {
      throw new Error(`Additional directory is unavailable: ${value}`);
    }
    resolved.add(realPath);
  }
  return { ...snapshot, additionalDirectories: [...resolved] };
}

function recordWorktreeLaunch(runId: string, workspace: Awaited<ReturnType<typeof workspaceService.get>>, attemptId?: string) {
  if (!workspace || !attemptId) return;
  let artifactId: number | undefined;
  attachWorktreeLog(workspace, attemptId, (summary) => {
    try {
      artifactId = runsRepo.writeWorktreeLog(runId, artifactId, summary);
      emit(CHANNELS.runs.eventPersisted, { runId, ts: Date.now() });
    } catch (error) {
      // A display failure must never reject a created run or a successful setup.
      console.error("[Worktree] Could not record setup status", error);
    }
  });
}

function workspaceSetupInstructions(workspace: Awaited<ReturnType<typeof workspaceService.get>>): string | null {
  if (!workspace?.setup) return null;
  const state = workspace.setup.state === "running" ? "is running in parallel" : "failed";
  return `Mains workspace setup ${state}. You can inspect and edit source files now. Before running tests, builds, dev servers, package installs or changing dependency manifests and lockfiles, call WaitForWorkspaceSetup. If running, wait again. If failed, tell the user they can use Retry setup in the chat and continue only work independent of setup. Do not start a second setup process.`;
}

function joinInstructions(...instructions: (string | null)[]): string | null {
  const parts = instructions.filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("\n\n") : null;
}
/** Image types the phone decodes on its own, by extension — `nativeImage` reads only PNG and JPEG. */
const RAW_IMAGE_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

const outputReadSelections = new Map<string, { artifact: RunArtifactResponse; sourcePath: string; replica: boolean; expiresAt: number }>();

async function selectedOutputArtifacts(run: RunResponse) {
  const terminal = run.status !== "running" && run.status !== "queued";
  const artifacts = runsRepo.findOutputArtifactKeys(run.id);
  const history = {
    artifacts,
    turns: await runsRepo.findTurnsByRun(run.id),
    terminal,
  };
  const replies = deliverableReplies(history);
  const messageIds = new Set(
    replies.flatMap((reply) => reply.messages.flat().map((row) => row.id)),
  );
  // Load only the selected reply bodies. Tool records and the transcript's
  // paging or deferred previews cannot change which deliverables Atlas sees.
  const hydratedArtifacts = await Promise.all(
    artifacts.map(async (row) =>
      messageIds.has(row.id)
        ? ((await runsRepo.findArtifactById(row.id)) ?? row)
        : row,
    ),
  );
  const root = await runsService.getRunExecutionRoot(run.id);
  const extraRoots = [
    path.join(
      getBackendRuntime().getPath("userData"),
      "generated-images",
      run.id,
    ),
  ];
  if (
    run.providerId === "codex" &&
    run.sessionId &&
    /^[\w-]+$/.test(run.sessionId)
  )
    extraRoots.push(
      path.join(os.homedir(), ".codex", "generated_images", run.sessionId),
    );
  return (
    await projectRunDeliverables({
      ...history,
      artifacts: hydratedArtifacts,
      runId: run.id,
      root,
      extraRoots,
    })
  ).filter((row) => row.metadata?.outputSelected);
}

async function selectedArtifacts(
  run: RunResponse,
  artifacts: RunArtifactResponse[],
  outputWindow?: {
    artifacts: RunArtifactResponse[];
  },
) {
  // Replica paths name the source filesystem. Its stored transcript is readable
  // without discovering deliverables or hashing files on the viewing backend.
  if (run.isReplica) return replicaArtifacts(run.id, artifacts);
  let outputs = await selectedOutputArtifacts(run);
  if (outputWindow) {
    const artifactIds = new Set(outputWindow.artifacts.map((row) => row.id));
    outputs = outputs.filter((row) => {
      const anchor = row.metadata!.outputAnchor as {
        source: string;
        id: number;
      };
      return artifactIds.has(anchor.id);
    });
  }
  return withImageContentHashes([
    ...artifacts.filter(
      (row) => row.metadata?.source === HTML_APP_ARTIFACT_SOURCE || !["file", "document", "image"].includes(row.kind),
    ),
    ...outputs,
  ]);
}

/** Reconstitute the existing selected-output projection from authenticated manifests,
 * without walking the source filesystem or creating another artifact ledger. */
function replicaArtifacts(runId: string, artifacts: RunArtifactResponse[]): RunArtifactResponse[] {
  const outputs: RunArtifactResponse[] = [];
  for (const artifact of artifacts) {
    const snapshots = artifact.metadata?.bridgeOutputs;
    if (!Array.isArray(snapshots)) continue;
    for (const output of snapshots) {
      if (!output || typeof output.path !== "string" || !["image", "document"].includes(output.kind)) continue;
      const id = -parseInt(createHash("sha256").update(JSON.stringify([runId, output.metadata?.outputTurn, output.path])).digest("hex").slice(0, 13), 16) - 1;
      outputs.push({ ...artifact, id, kind: output.kind, path: null, content: "", blobData: null,
        metadata: { ...output.metadata, path: output.path, bridgeSourceArtifactId: artifact.id, bridgeSourcePath: output.path } });
    }
  }
  return [...artifacts.filter((row) => !["image", "file", "document"].includes(row.kind) || !outputs.some((output) =>
    output.metadata?.bridgeSourceArtifactId === row.id || output.metadata?.path === (row.path ?? row.metadata?.path))), ...outputs];
}

/** Last model that actually handled a turn, falling back to the run's initial snapshot. */
function latestKnownModel(
  turns: RunTurnResponse[],
  initialModel: string | null,
): string | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    const model = turns[i]?.model?.trim();
    if (model) return model;
  }
  return initialModel?.trim() || undefined;
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

async function resolveRunAppEntry(root: string | null, reference: string): Promise<string> {
  const candidate = resolveOutputFilePath(reference, root);
  if (!root || !candidate || !/\.html?$/i.test(candidate)) {
    throw new Error("Supply a local .html or .htm file in this conversation's working directory");
  }
  const stats = await fs.promises.lstat(candidate);
  if (!stats.isFile()) throw new Error("The app entry must be a regular file");
  if (!stats.size || stats.size > HTML_APP_MAX_BYTES) throw new Error("The app entry must be nonempty and at most 10 MiB");
  const [realRoot, entry] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(candidate)]);
  if (entry === realRoot || !isWithin(realRoot, entry)) {
    throw new Error("The app entry is outside this conversation's working directory");
  }
  return entry;
}

/**
 * Where the browser inspector writes its screenshots — the one directory a run
 * attachment's `sourcePath` may point into (see run-attachments.ts).
 */
async function browserCaptureDir(): Promise<string> {
  return path.join(getBackendRuntime().getPath("userData"), "browser-captures");
}

/** Agent prose may append an editor line locator; it is not part of the path. */
function stripTextFileLocator(filePath: string): string {
  const hash = filePath.match(/^(.*?)#L\d+(?:-\d+)?$/);
  if (hash) return hash[1];
  const colon = filePath.match(/^(.*?):\d+(?::\d+)?$/);
  return colon ? colon[1] : filePath;
}

function decodeFileReference(filePath: string): string {
  try {
    return decodeURIComponent(filePath);
  } catch {
    return filePath;
  }
}

function isMarkdownPath(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  return extension === ".md" || extension === ".markdown";
}

function findMarkdownByBasename(
  root: string,
  reference: string,
): string | null {
  const wantedName = path.basename(reference);
  const wantedSuffix = reference.replace(/^\.\//, "").split(path.sep).join("/");
  const matches: string[] = [];
  let seen = 0;

  const visit = (directory: string, depth: number) => {
    if (
      depth > RUN_TEXT_SEARCH_MAX_DEPTH ||
      seen >= RUN_TEXT_SEARCH_MAX_ENTRIES
    )
      return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++seen > RUN_TEXT_SEARCH_MAX_ENTRIES) return;
      if (entry.isSymbolicLink()) continue;
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!RUN_TEXT_SEARCH_EXCLUDES.has(entry.name))
          visit(candidate, depth + 1);
      } else if (entry.isFile() && entry.name === wantedName) {
        matches.push(candidate);
      }
    }
  };

  visit(root, 0);
  return (
    matches.find((candidate) =>
      path
        .relative(root, candidate)
        .split(path.sep)
        .join("/")
        .endsWith(wantedSuffix),
    ) ??
    matches[0] ??
    null
  );
}

function readMarkdownWithinRoot(
  root: string,
  candidate: string,
): RunTextFile | null {
  const resolvedCandidate = path.resolve(candidate);
  if (!isWithin(root, resolvedCandidate)) return null;

  let realCandidate: string;
  try {
    realCandidate = fs.realpathSync(resolvedCandidate);
  } catch {
    return null;
  }
  // Check again after following links. A symlink inside the run must not escape it.
  if (!isWithin(root, realCandidate)) return null;

  const stats = fs.lstatSync(realCandidate);
  if (!stats.isFile()) throw new Error("Cannot read non-regular file");
  if (stats.size > RUN_TEXT_FILE_MAX_BYTES)
    throw new Error("Markdown file is too large");

  const bytes = fs.readFileSync(realCandidate);
  if (bytes.subarray(0, 8192).includes(0))
    throw new Error("This file isn't text");
  return {
    fileName: path.basename(realCandidate),
    relativePath: path.relative(root, realCandidate).split(path.sep).join("/"),
    content: bytes.toString("utf8"),
  };
}

/** Antigravity keeps its visible Markdown artifacts beside its private session data. */
function readAntigravityMarkdown(sessionId: string | null, reference: string): RunTextFile | null {
  if (!sessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return null;
  const brain = path.join(os.homedir(), ANTIGRAVITY_ARTIFACT_DIRECTORY);
  const directory = path.join(brain, sessionId);
  const candidate = path.resolve(directory, reference);
  const name = path.basename(candidate);
  if (path.dirname(candidate) !== directory || name.startsWith(".")) return null;

  let root: string;
  try {
    root = path.join(fs.realpathSync(brain), sessionId);
    // Refuse linked sessions and artifacts, including links into private
    // subdirectories of the same session.
    if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(path.join(root, name)).isFile()) return null;
  } catch {
    return null;
  }
  return readMarkdownWithinRoot(root, path.join(root, name));
}
// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

function generateRunId(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex").substring(0, 16);
}

async function saveRunContext(runId: string, items: StartRunContextItem[] | undefined): Promise<void> {
  for (const { kind, ref, content, metadata } of items ?? []) {
    await runsRepo.insertContext({ runId, kind, ref, content, contentHash: content ? hashContent(content) : undefined, metadata });
  }
}

/**
 * Best-effort space lookup for harness composition: a missing space must not
 * block a run, so failures resolve to null (default-mode harness, no custom
 * system prompt).
 */
async function findSpaceForRun(spaceId: string | null | undefined) {
  if (!spaceId) return null;
  try {
    return await spaceService.getById(spaceId);
  } catch (err) {
    console.error("[RunsService] Space lookup failed for harness:", err);
    return null;
  }
}

/**
 * Resolve the experience mode for a new run: the payload's space if given,
 * otherwise the active space. Snapshotted onto the run row so resume/fork
 * keep behaving under the mode the run started with. The caller validates
 * that the resolved Space exists and owns the selected account/provider.
 */
async function buildAssistantInstructions(runId: string, assistantId: string | null | undefined, accountId: string, query: string, config: Record<string, unknown> | null): Promise<string | null> {
  if (!assistantId) return null;
  const content = await assistantsService.runInstructions(assistantId, accountId, query, config?.assistantSkillTool === true, config?.assistantSkillCreatorTool === true);
  await runsRepo.insertContext({ runId, kind: "note", content, contentHash: hashContent(content), metadata: { origin: "assistant-context", assistantId } });
  return content;
}

async function resolveRunMode(spaceId: string | undefined): Promise<{
  spaceId: string | undefined;
  mode: ModeId;
  space: Awaited<ReturnType<typeof spaceService.getById>> | null;
}> {
  try {
    let resolvedSpaceId = spaceId;
    if (!resolvedSpaceId) {
      const settings = await appSettingsService.getSettings();
      resolvedSpaceId = settings.activeSpaceId ?? undefined;
    }
    const space = await findSpaceForRun(resolvedSpaceId);
    return {
      spaceId: resolvedSpaceId,
      mode: space?.mode ?? DEFAULT_MODE_ID,
      space,
    };
  } catch (err) {
    console.error("[RunsService] Mode resolution failed, using default:", err);
    return { spaceId, mode: DEFAULT_MODE_ID, space: null };
  }
}

async function validateCollectionForRun(
  collectionId: string | null | undefined,
  accountId: string,
  mode: ModeId,
): Promise<string | undefined> {
  if (!collectionId) return undefined;
  if (mode === "developer") {
    throw new Error("Developer runs cannot belong to a collection");
  }
  const collection = await collectionsService.get({
    id: collectionId,
    accountId,
  });
  if (!collection) throw new Error("Collection not found");
  if (collection.accountId !== accountId) {
    throw new Error("Collection does not belong to this account");
  }
  if (collection.isArchived) {
    throw new Error("Archived collections cannot accept runs");
  }
  return collection.id;
}

/** How long an automatic title waits for the name some providers give their own chats. */
const NATIVE_TITLE_WAIT_MS = 20_000;

function generateRunTitle(
  runId: string,
  adapter: WorkRunAdapter,
  provider: ProviderResponse,
  goal: string,
  context?: StartRunContextItem[],
): void {
  // A model with nothing to name answers with a remark about the missing message.
  if (!goal.trim() && !context?.length) return;
  void runSessionRegistry.trackTitle(async (signal) => {
    const save = async (title: string, automaticTitle: AutomaticTitleSource) => {
      await runsRepo.updateRun(runId, { title }, { automaticTitle });
      emit(CHANNELS.runs.updated, { runId, ts: Date.now() });
    };
    const fallback = fallbackTitle(goal) || path.basename(context?.find((item) => item.ref)?.ref ?? "");
    const chosen = !!textGenerationChoice(provider.config).model;
    try {
      if (!chosen && adapter.nativeTitles) {
        await save(fallback, "generated");
        await delay(NATIVE_TITLE_WAIT_MS, undefined, { signal });
        const run = await runsRepo.findRunById(runId);
        if (!run || (run.title ?? "") !== fallback) return;
      }
      const title = await awaitResourceResult(
        generateChatTitle(adapter, provider, goal, context as WorkRunContextItem[], signal), signal,
      );
      signal.throwIfAborted();
      await save(title, chosen ? "chosen" : "generated");
    } catch (err) {
      if (signal.aborted) return;
      console.warn(`[RunsService] Title generation failed for ${runId}, using fallback:`, err);
      await save(fallback, "generated");
    }
  }).catch((err) => console.error(`[RunsService] Failed to save title for ${runId}:`, err));
}

/** Broadcast statusChanged for runs that fail before a session is created. */
function broadcastStatusChangedPreSession(runId: string, status: string): void {
  emit("runs:statusChanged", { runId, status, ts: Date.now() });
}

async function findFollowUpSource(runId: string, turnId: number) {
  const run = await runsRepo.findRunById(runId);
  if (run?.providerId !== PROVIDER_IDS.codex || run.isArchived || run.isReplica || run.status !== "succeeded" || !run.sessionId) return null;
  const turn = await runsRepo.findLatestTurnByRun(runId);
  const providerTurnId = turn?.metadata?.providerTurnId;
  if (turn?.id !== turnId || turn.status !== "completed" || typeof providerTurnId !== "string" ||
      turn.metadata?.inputSource === "voice" || isRunResponseStarting(runId) || realtimeConnections.has(runId)) return null;
  return { threadId: run.sessionId, providerTurnId };
}

/** Wire an adapter run promise to session.finalize. Idempotent on both sides. */
function wireSessionCompletion(
  runPromise: Promise<WorkRunResult>,
  session: RunSession,
): void {
  runPromise
    .then((result) => {
      const status: RunSessionResult["status"] =
        result.status === "succeeded"
          ? "succeeded"
          : result.status === "canceled"
            ? "canceled"
            : "failed";
      return session.finalize({
        status,
        summary: result.status === "failed" ? result.summary : undefined,
        stopReason: result.stopReason,
        usage: result.usage,
        providerTurnId: result.providerTurnId,
      });
    })
    .catch((err) =>
      session.finalize({
        status: "failed",
        summary: err instanceof Error ? err.message : String(err),
      }),
    );
}

/**
 * Pre-session failure recovery — the orchestrator threw before adapter wiring.
 * If a session somehow registered, finalize it; else write status directly.
 */
async function handlePreSessionFailure(
  runId: string,
  error: unknown,
): Promise<void> {
  const errorMessage = error instanceof Error ? error.message : String(error);
  console.error(
    `[RunsService] Pre-session failure for ${runId}:`,
    errorMessage,
  );
  const session = runSessionRegistry.get(runId);
  if (session) {
    await session.finalize({ status: "failed", summary: errorMessage });
    return;
  }
  try {
    await runsRepo.updateRun(runId, {
      status: "failed",
      endedAt: new Date(),
      lastError: errorMessage,
    });
  } catch {
    // Run row may not exist yet — ignore
  }
  broadcastStatusChangedPreSession(runId, "failed");
}

type RunSessionLifecycleAction = "archive" | "unarchive" | "delete";

/**
 * Keep Mains' archived-run state aligned with Codex's persisted thread store.
 *
 * **Best effort by design.** Mains owns its own archive/unarchive/delete state;
 * the Codex thread store is a second copy the user can mutate independently
 * (from the Codex CLI, or by deleting the rollout). Archiving a run in Mains
 * that was already archived on the Codex side answers
 * `no rollout found for thread id … (-32600)` — the two stores agreeing, not a
 * reason to refuse the local mutation. Every failure here is therefore logged
 * and swallowed, so the Codex layer can never block the operation the user
 * actually asked for.
 */
async function syncCodexRunSession(
  run: RunResponse,
  action: RunSessionLifecycleAction,
): Promise<void> {
  if (run.providerId !== PROVIDER_IDS.codex || !run.sessionId) return;

  try {
    const provider = await providersService.getById(run.providerId);
    if (!provider) return;

    const adapter = createWorkAdapter(provider);
    const lifecycleMethod =
      action === "archive"
        ? adapter.archiveSession
        : action === "unarchive"
          ? adapter.unarchiveSession
          : adapter.deleteSession;

    if (!lifecycleMethod) return;
    await lifecycleMethod.call(adapter, run.id);
  } catch (err) {
    console.warn(
      `[RunsService] Codex thread ${action} failed for run ${run.id}; ` +
        `continuing with the local ${action}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

// ─────────────────────────────────────────────────────────────
// Runs Service
//
// Throw-style: methods return plain values and throw on failure; the
// ServiceResponse envelope is applied by handle() at the IPC seam.
// Single-item reads return null for absence; mutations on a missing
// target throw (see CONTEXT.md "absence rule").
// ─────────────────────────────────────────────────────────────
function assertRunCanRetire(runId: string): void {
  if (isRunResponseStarting(runId) || runSessionRegistry.get(runId) || realtimeConnections.has(runId)) {
    throw new Error("Stop active responses and voice chat before archiving or deleting this run.");
  }
}

// Claiming the parent blocks new children and continuations until the whole
// family has retired. SQLite applies the archive update or cascade atomically.
async function retireChatFamily(run: RunResponse, action: RunSessionLifecycleAction) {
  if (run.sideChatParentId) {
    assertRecordAvailable(recordKey("run", run.sideChatParentId));
    if (action !== "delete") throw new Error("Archive or restore the original conversation instead.");
  }
  const family = [run, ...runsRepo.sideChats(run.id)];
  for (const child of family.slice(1)) {
    assertRecordAvailable(recordKey("run", child.id));
    assertRunCanRetire(child.id);
  }
  for (const chat of family) await syncCodexRunSession(chat, action);
  return family;
}

function assertProviderRunnable(providerId: string): void {
  if (providerId === LEGACY_COPILOT_PROVIDER_ID) {
    throw new Error("GitHub Copilot is no longer available. Existing conversations are read-only.");
  }
}

function isLegacyCursorImageRun(run: RunResponse): boolean {
  return run.providerId === PROVIDER_IDS.cursor && run.mode === "work" && run.configSnapshot?.atlasImage === true;
}

function assertRunRunnable(run: RunResponse): void {
  assertProviderRunnable(run.providerId);
  if (isLegacyCursorImageRun(run)) {
    throw new Error("This Atlas image conversation is read-only. Start a new image with Codex.");
  }
}

function assertRunTarget(run: RunResponse, expected: RunTarget | undefined): void {
  if (expected !== undefined && (!expected || expected.providerId !== run.providerId ||
      expected.spaceId !== (run.spaceId ?? null))) {
    throw new Error("The provider or Space changed. Review this conversation before sending again.");
  }
}

function assertProviderVisible(providerId: string, hiddenProviderId?: string): void {
  if (hiddenProviderId && providerId === hiddenProviderId) {
    throw new Error("Update Mains on your iPhone to use this provider.");
  }
}

function mateToolSelection(assistant: { id: string; accountId: string } | null | undefined) {
  if (!assistant) return {};
  const current = assistantsService.require(assistant.id, assistant.accountId);
  return { mateMcpServers: current.mcpServers ?? [], mateIntegrations: current.integrationIds ?? [] };
}

// Pulse, webhooks and delegated tasks share these entry points with the UI.
// Only the caller knows whether a person is available for this turn.
type RunOrigin = "interactive" | "background";

export const runsService = {
  previewHandoff: previewRunHandoff,

  startHandoff(payload: StartRunHandoffPayload) {
    return startRunHandoff(payload, (input) => this.executeRun(input, undefined, "interactive"));
  },

  async handoffInPlace(payload: HandoffInPlacePayload, hiddenProviderId?: string, pairedDevice = false): Promise<RunResponse> {
    if (typeof payload?.runId !== "string") throw new Error("Invalid handoff request.");
    const { runId, sourceProviderId, targetSpaceId } = payload;
    if (pairedDevice && (typeof payload.targetProviderId !== "string" ||
        (payload.sourceSpaceId !== null && typeof payload.sourceSpaceId !== "string") ||
        Object.keys(payload).some(key => !["runId", "sourceProviderId", "sourceSpaceId", "targetProviderId", "targetSpaceId"].includes(key)))) {
      throw new Error("Invalid phone handoff request.");
    }
    assertOwnedRecord("runs", runId);
    assertProviderVisible(sourceProviderId, hiddenProviderId);
    const release = claimRunResponse(runId);
    try {
      const { run, provider, model } = await prepareInPlaceHandoff(payload);
      const providerId = provider.id;
      assertProviderVisible(providerId, hiddenProviderId);
      const controls = payload.selection?.config === undefined ? undefined
        : validateConversationSettings(providerId, { model: model.id, config: payload.selection.config }).config;
      const settings = resolveConversationSettings(providerId, provider.config,
        composeConfigSnapshot(run.mode, providerId, { goalMode: false, planMode: false, ...controls }),
        model.id, undefined, { inheritProviderPermissions: true });
      const effortKey = providerId === PROVIDER_IDS.codex ? "modelReasoningEffort" : "effortLevel";
      const levels = model.supportedEffortLevels ?? [];
      if (payload.selection) {
        const { effort, thinkingMode } = payload.selection;
        settings.config.ultracode = effort === "ultracode";
        settings.config[effortKey] = settings.config.ultracode ? "" : effort;
        settings.config.thinkingMode = thinkingMode;
      } else if (!levels.some((level) => level === settings.config[effortKey])) {
        settings.config[effortKey] = levels.find((level) => level === "medium") ?? levels[0] ?? "";
        settings.config.thinkingMode = !!settings.config[effortKey];
      }
      // Carry only conversation-level references. The new provider gets its
      // own permissions, output style and model, subject to the same mode.
      const previous = run.configSnapshot;
      const supportsFolders = providerId === PROVIDER_IDS.claude || providerId === PROVIDER_IDS.codex;
      const configSnapshot = normalizeAdditionalDirectories(composeConfigSnapshot(run.mode, providerId, {
        ...(previous?.providerHandoff ? { providerHandoff: previous.providerHandoff } : {}),
        ...(previous?.atlasPageId ? { atlasPageId: previous.atlasPageId } : {}),
        ...(supportsFolders && previous?.additionalDirectories ? { additionalDirectories: previous.additionalDirectories } : {}),
        ...(providerId === PROVIDER_IDS.claude && typeof provider.config?.outputStyle === "string"
          ? { outputStyle: provider.config.outputStyle } : {}),
        ...settings.config, conversationSettings: settings, handoffPending: true,
      }), providerId);
      if (!configSnapshot) throw new Error("Missing handoff settings.");
      // The desktop queue can change during the asynchronous provider checks.
      if (pairedDevice && runQueueProjections.read(runId).length) {
        throw new Error("Finish or remove queued messages on your computer before changing providers.");
      }
      const updated = runsRepo.handoffInPlace(run, { providerId, spaceId: targetSpaceId, model: model.id, configSnapshot }, hiddenProviderId);
      if (!updated) throw new Error(RUN_HANDOFF_STALE);
      getWorkAdapter(sourceProviderId)?.detachSession?.(runId);
      emit(CHANNELS.runs.updated, { runId, ts: Date.now() });
      // Open transcripts also need the provider stamped on previous turns.
      emit(CHANNELS.runs.eventPersisted, { runId, ts: Date.now() });
      return updated;
    } finally {
      release();
    }
  },

  async createRealtimeConversation(
    payload: CreateRealtimeConversationPayload,
  ): Promise<CreateRealtimeConversationResponse> {
    const { assistantId } = payload;
    if (assistantId !== undefined && [payload.spaceId, payload.mode, payload.workspaceId, payload.collectionId,
      payload.conversationSettings, payload.additionalDirectories].some(value => value !== undefined)) {
      throw new Error("A Mate voice chat uses the Mate’s saved profile.");
    }
    const assistant = assistantId === undefined ? null : assistantsService.requireForWork(assistantId, payload.accountId);
    const { spaceId, mode: spaceMode, space } = assistant
      ? { spaceId: assistant.spaceId, mode: "work" as const, space: assistant.spaceSnapshot }
      : await resolveRunMode(payload.spaceId);
    if (!spaceId || !space)
      throw new Error("A valid space is required to start voice chat");
    if (space.accountId !== payload.accountId)
      throw new Error("Space does not belong to this account");
    if (space.providerId !== PROVIDER_IDS.codex)
      throw new Error("Voice chat is currently available for Codex.");
    const mode = payload.mode === undefined ? spaceMode : payload.mode;
    if (!isModeId(mode) || !providerSupportsMode(space.providerId, mode)) {
      throw new Error("This mode is unavailable for voice chat.");
    }
    const provider = await providersService.getById(space.providerId);
    if (!provider?.isEnabled || provider.kind !== "agent_runtime")
      throw new Error("Codex is not enabled");
    let workspace: Awaited<ReturnType<typeof workspaceService.get>> = null;
    if (mode === "developer") {
      if (!payload.workspaceId)
        throw new Error("Select a workspace before starting voice chat.");
      workspace = await workspaceService.get(payload.workspaceId);
      if (workspace) assertOwnedRecord("workspaces", workspace.id);
      if (!workspace) throw new Error("Workspace not found");
      if (workspace.accountId !== payload.accountId)
        throw new Error("Workspace does not belong to this account");
      assertWorkspaceCanExecute(workspace);
    } else if (payload.workspaceId) {
      throw new Error("Work and Chat runs do not use a workspace");
    }
    const collectionId = assistant ? undefined : await validateCollectionForRun(payload.collectionId, payload.accountId, mode);
    if (assistant) assertRecordAvailable(recordKey("assistant", assistant.id, payload.accountId));
    const settings = resolveConversationSettings(
      space.providerId,
      provider.config,
      composeConfigSnapshot(mode, space.providerId, null),
      assistant?.model,
      assistant?.conversationSettings ?? payload.conversationSettings,
      { inheritProviderPermissions: true },
    );
    const configSnapshot = normalizeAdditionalDirectories(
      composeConfigSnapshot(mode, space.providerId, {
        ...(assistant ? { assistantId: assistant.id, assistantSkillTool: true, assistantSkillCreatorTool: true } : {}),
        ...settings.config,
        conversationSettings: settings,
        ...(payload.additionalDirectories !== undefined
          ? { additionalDirectories: payload.additionalDirectories }
          : {}),
      }),
      space.providerId,
    );
    const runId = generateRunId();
    // No work has started: the existing terminal status represents an idle
    // conversation. Its first prompt, turn and timestamps come from real input.
    await runsRepo.insertRun({
      id: runId,
      accountId: payload.accountId,
      workspaceId: workspace?.id,
      collectionId,
      spaceId,
      assistantId: assistant?.id,
      providerId: space.providerId,
      mode,
      model: settings.model || undefined,
      status: "succeeded",
      configSnapshot: configSnapshot ?? undefined,
      toolPolicySnapshot: composeToolPolicy(mode, null) ?? undefined,
    });
    recordWorktreeLaunch(runId, workspace, payload.worktreeAttemptId);
    emit(CHANNELS.runs.updated, { runId, ts: Date.now() });
    return assistant ? { runId, assistantId: assistant.id } : { runId };
  },

  async startRealtime(payload: RunRealtimeStartPayload, owner?: { deviceId: string; clientId?: string; signal?: AbortSignal }): Promise<void> {
    if (owner?.signal?.aborted) throw new Error("The voice connection was closed.");
    assertOwnedRecord("runs", payload.runId);
    assertRecordAvailable(recordKey("run", payload.runId));
    if (
      typeof payload?.connectionId !== "string" ||
      !/^[\w-]{1,80}$/.test(payload.connectionId) ||
      typeof payload.sdp !== "string" ||
      payload.sdp.length > 262_144 ||
      !payload.sdp.startsWith("v=0")
    ) {
      throw new Error("Invalid voice connection request.");
    }
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.sideChatParentId) throw new Error("Voice is unavailable in read-only side chats.");
    if (run.accountId !== payload.accountId)
      throw new Error("Run does not belong to this account");
    if (run.isArchived)
      throw new Error(
        "Unarchive this conversation before starting voice chat.",
      );
    if (run.providerId !== PROVIDER_IDS.codex)
      throw new Error("Voice chat is currently available for Codex.");
    if (isRunResponseStarting(run.id))
      throw new Error(
        "Wait for this response to start before opening voice chat.",
      );
    if (realtimeConnections.has(run.id))
      throw new Error("Voice chat is already active for this conversation.");
    if (owner?.signal?.aborted) throw new Error("The voice connection was closed.");
    assertRecordAvailable(recordKey("run", run.id));
    const assistant = run.assistantId ? assistantsService.requireForWork(run.assistantId, run.accountId) : null;
    if (assistant) assertRecordAvailable(recordKey("assistant", assistant.id, run.accountId));
    let prepared!: () => void;
    const connection: NonNullable<ReturnType<typeof realtimeConnections.get>> =
      {
        connectionId: payload.connectionId,
        assistantId: assistant?.id ?? null,
        deviceId: owner?.deviceId,
        cancelRequested: false,
        prepared: new Promise<void>((resolve) => {
          prepared = resolve;
        }),
      };
    realtimeConnections.set(run.id, connection);
    // A killed/backgrounded phone cannot leave an unowned native call alive.
    // Failed closure retains the claim and retries until native teardown confirms.
    if (owner?.signal) {
      const signal = owner.signal;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const close = () => {
        if (realtimeConnections.get(run.id) !== connection) return;
        void runsService.stopRealtime(payload, owner.deviceId).catch(() => {
          if (realtimeConnections.get(run.id) !== connection) return;
          retry = setTimeout(close, 2_000);
          retry.unref();
        });
      };
      signal.addEventListener("abort", close, { once: true });
      connection.releaseOwner = () => { signal.removeEventListener("abort", close); clearTimeout(retry); };
      if (signal.aborted) close();
    }
    const realtimeScope = owner?.clientId ? { clientId: owner.clientId } : { excludeDevices: true };
    let coordinator: ReturnType<typeof createVoiceTaskCoordinator> | undefined;
    try {
      const provider = await providersService.getById(run.providerId);
      if (!provider?.isEnabled) throw new Error("Codex is not enabled");
      const adapter = createWorkAdapter(provider);
      if (!adapter.startRealtime)
        throw new Error("This provider does not support voice chat.");
      const workspace = run.workspaceId
        ? await workspaceService.get(run.workspaceId)
        : null;
      if (run.workspaceId && !workspace)
        throw new Error("Run workspace no longer exists");
      if (workspace)
        assertWorkspaceCanExecute(workspace);
      const execution = resolveRunExecution({
        runId: run.id,
        mode: run.mode,
        workspace,
      });
      const turns = await runsRepo.findTurnsByRun(run.id);
      // An already-running thread keeps the permissions/model it started with.
      const settings = resolveConversationSettings(
        run.providerId,
        provider.config,
        run.configSnapshot,
        latestKnownModel(turns, run.model),
        runSessionRegistry.get(run.id)
          ? undefined
          : assistant?.conversationSettings ?? payload.conversationSettings,
      );
      const configSnapshot = normalizeAdditionalDirectories(
        composeConfigSnapshot(run.mode, run.providerId, {
          ...(run.configSnapshot ?? {}),
          ...(assistant ? { assistantId: assistant.id } : {}),
          ...settings.config,
          conversationSettings: settings,
        }),
        run.providerId,
      );
      const toolPolicy = composeToolPolicy(run.mode, run.toolPolicySnapshot);
      const space = assistant?.spaceSnapshot ?? await findSpaceForRun(run.spaceId);
      const projectInstructions = await buildCollectionSourceInstructions({
        runId: run.id,
        accountId: run.accountId,
        collectionId: run.collectionId,
        cwd: execution.workspaceId ? null : execution.cwd,
      });
      const linkedArtifacts = await runsRepo.findArtifactsByRun(run.id);
      const links = linkedArtifacts.flatMap((artifact) => {
        const link = artifact.metadata?.voiceTask as VoiceTaskLink | undefined;
        return artifact.metadata?.kind === "voice-task" &&
          link &&
          typeof link.id === "string" &&
          typeof link.taskKey === "string" &&
          typeof link.title === "string"
          ? [link]
          : [];
      });
      coordinator = createVoiceTaskCoordinator({
        parentRunId: run.id,
        accountId: run.accountId,
        links,
        isActive: () =>
          realtimeConnections.get(run.id) === connection &&
          !connection.cancelRequested,
        async create(args) {
          const providerTurnLineage = nativeTurnId
            ? {
                parentTurnId: nativeTurnId,
                rootTurnId: nativeRootTurnId ?? nativeTurnId,
              }
            : undefined;
          const target = assistant
            ? { spaceId: assistant.spaceId, space: assistant.spaceSnapshot }
            : await resolveRunMode(run.spaceId ?? undefined);
          if (
            !target.space ||
            target.space.accountId !== run.accountId ||
            target.space.providerId !== run.providerId
          ) {
            throw new Error(
              "The voice conversation's space settings changed. Reopen voice in the intended space before delegating work.",
            );
          }
          const { runId } = await runsService.executeRun({
            accountId: run.accountId,
            assistantId: assistant?.id,
            providerId: run.providerId,
            spaceId: target.spaceId ?? undefined,
            mode: run.mode,
            workspaceId: run.workspaceId ?? undefined,
            collectionId: run.collectionId ?? undefined,
            goal: args.prompt,
            providerTurnLineage,
            model: settings.model || undefined,
            conversationSettings: settings,
            systemPrompt: run.systemPrompt ?? undefined,
            configSnapshot: configSnapshot ?? undefined,
            toolPolicySnapshot: toolPolicy ?? undefined,
            initialContext: [
              {
                kind: "note",
                content: `This task was delegated from a Mains voice conversation. Follow the user's task and constraints; write progress and the final report in this working chat. The voice conversation can send follow-up instructions.`,
                metadata: {
                  voiceDelegation: {
                    parentRunId: run.id,
                    title: run.title || "Voice conversation",
                    taskKey: args.taskKey,
                  },
                },
              },
            ],
          });
          return {
            id: runId,
            taskKey: args.taskKey,
            title: args.title,
            spaceId: target.spaceId ?? null,
            providerId: run.providerId,
            mode: run.mode,
            workspaceId: run.workspaceId,
            collectionId: run.collectionId,
          };
        },
        async persist(link) {
          // The coordinator already owns the created worker before either
          // checkpoint. A retry must save this link, never execute work again.
          await runsService.updateRun(link.id, { title: link.title });
          await insertRunInputArtifact(run.id, {
            type: "artifact",
            kind: "report",
            content: link.title,
            metadata: {
              kind: "voice-task",
              source: "voice-coordinator",
              voiceTask: link,
            },
          });
          emit(CHANNELS.runs.eventPersisted, { runId: run.id, ts: Date.now() });
          emit(CHANNELS.runs.updated, { runId: link.id, ts: Date.now() });
        },
        getRun: (id) => runsService.getRunById(id),
        getTurns: (id) => runsService.getTurnsByRun(id),
        getArtifacts: (id) => runsService.getArtifactsByRun(id),
        getTools: (id) => runsService.getToolCallsByRun(id),
        async inputAccepted(runId, clientUserMessageId) {
          return (
            await runsService.getInputStatus({
              runId,
              accountId: run.accountId,
              clientUserMessageId,
            })
          ).accepted;
        },
        async send(runId, message, clientUserMessageId, running) {
          const providerTurnLineage = nativeTurnId
            ? {
                parentTurnId: nativeTurnId,
                rootTurnId: nativeRootTurnId ?? nativeTurnId,
              }
            : undefined;
          const additionalContext: StartRunContextItem[] = [
            {
              kind: "note",
              metadata: {
                voiceDelegation: {
                  parentRunId: run.id,
                  title: run.title || "Voice conversation",
                },
              },
            },
          ];
          if (running)
            await runsService.steerRun({
              runId,
              accountId: run.accountId,
              message,
              clientUserMessageId,
              additionalContext,
            });
          else
            await runsService.continueRun({
              runId,
              accountId: run.accountId,
              message,
              clientUserMessageId,
              additionalContext,
              providerTurnLineage,
            });
        },
        async cancel(id) {
          await runsService.cancelRun(id);
        },
        async end() {
          emit(CHANNELS.runs.realtimeEvent, {
            runId: run.id,
            connectionId: payload.connectionId,
            type: "ending",
          } satisfies RunRealtimeEvent, realtimeScope);
          await runsService.stopRealtime({
            runId: run.id,
            accountId: run.accountId,
            connectionId: payload.connectionId,
          });
        },
        notify(content, announce) {
          if (
            realtimeConnections.get(run.id) !== connection ||
            connection.cancelRequested
          )
            return;
          emit(CHANNELS.runs.realtimeEvent, {
            runId: run.id,
            connectionId: payload.connectionId,
            type: "context",
            eventId: generateRunId(),
            content,
            announce,
          } satisfies RunRealtimeEvent, realtimeScope);
        },
      });
      connection.dispose = coordinator.dispose;
      let session: RunSession | undefined;
      let nativeTurnId: string | undefined;
      let nativeRootTurnId: string | undefined;
      let latestUserItemId: string | undefined;
      const transcriptContext = new Map<
        string,
        {
          steering: boolean;
          providerTurnId?: string;
          providerRootTurnId?: string;
        }
      >();
      const completedItems = new Set<string>();
      const itemTimestamps = new Map<string, number>();
      let persistence = Promise.resolve();
      let needsInitialGoal = !run.goal?.trim();
      const onRealtimeEvent = (event: RunRealtimeEvent) => {
        emit(CHANNELS.runs.realtimeEvent, event, realtimeScope);
        if (
          event.type === "closed" &&
          realtimeConnections.get(run.id) === connection
        ) {
          coordinator?.dispose();
          connection.releaseOwner?.();
          realtimeConnections.delete(run.id);
        }
        if (event.type === "started") coordinator?.activate();
        if (event.type !== "transcript" || completedItems.has(event.itemId))
          return;
        if (!transcriptContext.has(event.itemId)) {
          transcriptContext.set(event.itemId, {
            steering: !event.recovered && event.role === "user" && !!runSessionRegistry.get(run.id),
            providerTurnId: event.recovered ? undefined : nativeTurnId,
            providerRootTurnId: event.recovered ? undefined : nativeRootTurnId,
          });
          if (transcriptContext.size > 256)
            transcriptContext.delete(transcriptContext.keys().next().value!);
        }
        if (event.role === "user" && !event.recovered) latestUserItemId = event.itemId;
        // Capture delivery at speech start, not at transcript completion: the
        // initiating speech can finish transcription after its work has begun.
        const context = transcriptContext.get(event.itemId);
        const providerTurnId = context?.providerTurnId;
        const streamId = `voice-${payload.connectionId}-${event.itemId}`;
        const voiceStartedAt = event.observedAtMs ?? itemTimestamps.get(event.itemId) ?? Date.now();
        itemTimestamps.set(event.itemId, voiceStartedAt);
        if (itemTimestamps.size > 256)
          itemTimestamps.delete(itemTimestamps.keys().next().value!);
        const kind = event.role === "user" ? "user-prompt" : "report";
        const metadata = {
          source: event.role === "user" ? "user" : "agent_message",
          voice: true,
          clientUserMessageId: streamId,
          streamId,
          voiceStartedAt,
          itemId: event.itemId,
          realtimeSessionId: payload.connectionId,
          ...(event.recovered ? { voiceRecovered: true } : {}),
          ...(providerTurnId ? { providerTurnId } : {}),
          ...(context?.providerRootTurnId
            ? { providerRootTurnId: context.providerRootTurnId }
            : {}),
          ...(context?.steering ? { delivery: "steer" } : {}),
        };
        // Speech has its own lifetime, including while the work turn is idle.
        // Reuse chat snapshots; only final text takes the existing DB path.
        emit(CHANNELS.runs.ephemeralEvent, {
          runId: run.id,
          ts: voiceStartedAt,
          event: {
            type: "artifact",
            kind,
            content: event.text,
            streamId,
            metadata: { ...metadata, streaming: !event.final },
          },
        });
        if (!event.final) return;
        completedItems.add(event.itemId);
        if (completedItems.size > 256) {
          const oldest = completedItems.values().next().value!;
          completedItems.delete(oldest);
          transcriptContext.delete(oldest);
          itemTimestamps.delete(oldest);
        }
        const text = event.text.trim();
        if (!text) return;
        persistence = persistence
          .then(async () => {
            await insertRunInputArtifact(run.id, {
              type: "artifact",
              kind,
              content: event.text,
              metadata,
            });
            if (event.role === "user" && needsInitialGoal) {
              const initial = runsRepo.setInitialGoal(run.id, text);
              needsInitialGoal = false;
              if (initial) {
                emit(CHANNELS.runs.updated, { runId: run.id, ts: Date.now() });
                if (!initial.title?.trim()) {
                  generateRunTitle(run.id, adapter, provider, text);
                }
              }
            }
            emit(CHANNELS.runs.eventPersisted, {
              runId: run.id,
              ts: Date.now(),
            });
          })
          .catch((error) =>
            console.error(
              "[RunsService] Voice transcript persistence failed:",
              error,
            ),
          );
      };
      // Stop can arrive before the driver owns a native session. Keep the
      // claim through preparation and cancel before issuing the native start.
      if (connection.cancelRequested) {
        onRealtimeEvent({
          runId: run.id,
          connectionId: payload.connectionId,
          type: "closed",
          reason: "ended",
        });
        return;
      }
      await adapter.startRealtime(
        {
          runId: run.id,
          accountId: run.accountId,
          execution,
          connectionId: payload.connectionId,
          sdp: payload.sdp,
          model: settings.model || undefined,
          mode: run.mode,
          systemPrompt: run.systemPrompt,
          configSnapshot,
          toolPolicy,
          voiceTools: coordinator.tools,
          mateApprovalMode: assistant?.codexApprovalMode,
          ...mateToolSelection(assistant),
          voiceInstructions: `${VOICE_COORDINATOR_INSTRUCTIONS}\nPreviously linked working chats (use ListVoiceTasks for all): ${JSON.stringify(links.slice(-16).map(({ id, taskKey, title }) => ({ runId: id, taskKey, title })))}`,
          // Realtime initial items have a tighter startup limit than the backing thread.
          voiceInitialInstructions: assistant
            ? `You are ${JSON.stringify(assistant.name)}, a persistent Mains assistant. Ask the backing agent when you need more profile details or saved memories.\n${Array.from(assistant.instructions).slice(0, 1700).join("")}`
            : undefined,
          extraInstructions: joinInstructions(
            composeExtraInstructions(run.mode, space?.systemPrompt),
            assistant ? await assistantsService.runInstructions(assistant.id, run.accountId, run.goal ?? "", configSnapshot?.assistantSkillTool === true, configSnapshot?.assistantSkillCreatorTool === true) : null,
            projectInstructions,
            workspaceSetupInstructions(workspace),
            resolveAtlasPageContext(
              run.accountId,
              run.mode,
              undefined,
              run.configSnapshot?.atlasPageId,
            )?.instructions ?? null,
          ),
        },
        onRealtimeEvent,
        {
          async onTurnStarted(providerTurnId, message, model, lineage) {
            await runSessionRegistry.whenIdle(run.id);
            const fresh = await runsRepo.findRunById(run.id);
            if (!fresh || fresh.isArchived)
              throw new Error("This conversation is no longer available.");
            const existingTurns = await runsRepo.findTurnsByRun(run.id);
            nativeTurnId = providerTurnId;
            nativeRootTurnId = lineage?.rootTurnId;
            const context = latestUserItemId
              ? transcriptContext.get(latestUserItemId)
              : undefined;
            if (context && !context.providerTurnId) {
              context.providerTurnId = providerTurnId;
              context.providerRootTurnId = nativeRootTurnId;
            }
            await runsRepo.updateRun(
              run.id,
              {
                status: "running",
                startedAt: new Date(),
                endedAt: null,
                lastError: null,
                configSnapshot: configSnapshot ?? undefined,
                toolPolicySnapshot: toolPolicy ?? undefined,
              },
              { preserveConversationSettings: true },
            );
            if (workspace)
              await workspaceService.update(workspace.id, {
                status: "in_progress",
              });
            session = createRunSession({
              onTurnClosed: runsService.snapshotBridgeOutputs,
              runId: run.id,
              accountId: run.accountId,
              providerId: run.providerId,
              execution,
              initialPromptContent: message || "Voice request",
              initialModel: model,
              initialProviderTurnId: providerTurnId,
              initialTurnMetadata: {
                inputSource: "voice",
                realtimeSessionId: payload.connectionId,
                ...providerTurnLineageMetadata(lineage),
              },
              seedTurnIndex: existingTurns.reduce(
                (max, turn) => Math.max(max, turn.turnIndex),
                -1,
              ),
            });
          },
          async onEvent(event) {
            // Stamp work at its source; closing or changing calls cannot change
            // the presentation of already-delegated messages, tools or logs.
            const projected =
              event.type === "artifact" ||
              event.type === "tool_call" ||
              event.type === "log"
                ? {
                    ...event,
                    metadata: {
                      ...event.metadata,
                      inputSource: "voice",
                      realtimeSessionId: payload.connectionId,
                      ...(nativeTurnId ? { providerTurnId: nativeTurnId } : {}),
                      ...(nativeRootTurnId
                        ? { providerRootTurnId: nativeRootTurnId }
                        : {}),
                    },
                  }
                : event;
            await session?.project(projected);
          },
          async onCompleted(result) {
            if (session) await session.finalize(result);
            else if (result.status === "failed")
              await handlePreSessionFailure(
                run.id,
                new Error(result.summary || "Voice task failed."),
              );
            session = undefined;
            nativeTurnId = undefined;
            nativeRootTurnId = undefined;
          },
        },
      );
    } catch (error) {
      coordinator?.dispose();
      connection.releaseOwner?.();
      if (realtimeConnections.get(run.id) === connection)
        realtimeConnections.delete(run.id);
      throw error;
    } finally {
      prepared();
    }
  },

  async stopRealtime(payload: RunRealtimeStopPayload, deviceId?: string): Promise<void> {
    assertOwnedRecord("runs", payload.runId);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.accountId !== payload.accountId)
      throw new Error("Run does not belong to this account");
    const connection = realtimeConnections.get(run.id);
    if (!connection || connection.connectionId !== payload.connectionId) return;
    if (deviceId && connection.deviceId !== deviceId)
      throw new Error("This voice chat belongs to another device.");
    connection.cancelRequested = true;
    connection.dispose?.();
    await connection.prepared;
    if (realtimeConnections.get(run.id) !== connection) return;
    const provider = await providersService.getById(run.providerId);
    if (!provider)
      throw new Error(
        "Codex is unavailable. Voice chat closure could not be confirmed.",
      );
    const adapter = createWorkAdapter(provider);
    if (!adapter.stopRealtime)
      throw new Error("Voice chat closure is unavailable for this provider.");
    await adapter.stopRealtime(run.id, payload.connectionId);
  },
  // ─── Run Operations ───
  async getAllRuns(limit?: number, hiddenProviderId?: string): Promise<RunResponse[]> {
    return runsRepo.findAllRuns(limit, false, hiddenProviderId);
  },

  async listArchivedRuns(hiddenProviderId?: string): Promise<ArchivedRunResponse[]> {
    const archived = await runsRepo.findArchivedRuns(hiddenProviderId);
    if (archived.length === 0) return [];

    const workspaceIds = [
      ...new Set(
        archived
          .map((run) => run.workspaceId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const workspaceEntries = await Promise.all(
      workspaceIds.map(
        async (id) => [id, await workspaceService.get(id)] as const,
      ),
    );
    const workspaceById = new Map(workspaceEntries);

    // A workspace wears its project's icon, the same one the sidebar prints.
    const projectIds = [
      ...new Set(
        [...workspaceById.values()]
          .filter((workspace) => workspace !== null)
          .map((workspace) => workspace.projectId),
      ),
    ];
    const projectEntries = await Promise.all(
      projectIds.map(
        async (id) =>
          [id, (await projectsService.get(id))?.icon ?? null] as const,
      ),
    );
    const projectIconById = new Map(projectEntries);

    // Chats have no workspace — their collection names the group instead. One
    // list per account covers every run, archived collections included, so a
    // chat filed under a hidden project still finds its name.
    const accountIds = [
      ...new Set(
        archived.filter((run) => run.collectionId).map((run) => run.accountId),
      ),
    ];
    const collectionLists = await Promise.all(
      accountIds.map((accountId) =>
        collectionsService.list({ accountId, includeArchived: true }),
      ),
    );
    const collectionById = new Map(
      collectionLists.flat().map((collection) => [collection.id, collection]),
    );

    return archived.map((run) => {
      const workspace = run.workspaceId
        ? workspaceById.get(run.workspaceId)
        : null;
      const collection = run.collectionId
        ? collectionById.get(run.collectionId)
        : null;
      return {
        ...run,
        workspace: workspace
          ? {
              id: workspace.id,
              name: workspace.name,
              isArchived: workspace.isArchived,
              icon: projectIconById.get(workspace.projectId) ?? null,
            }
          : null,
        collection: collection
          ? {
              id: collection.id,
              name: collection.name,
              icon: collection.icon,
            }
          : null,
      };
    });
  },

  /**
   * The runs that are still working, whichever space or workspace they belong
   * to — what the sidebar's background-runs dock lists.
   *
   * The DB row says a run is `running`; the session registry says it *still* is.
   * A crash (or a kill -9 that skips the before-quit finalize) leaves rows that
   * satisfy the first and not the second, and a card for one of those would
   * offer the user a session that no longer exists. Queued runs have no session
   * yet by definition, so they pass on the row alone.
   */
  async listActiveRuns(hiddenProviderId?: string): Promise<ActiveRunResponse[]> {
    const pending = await runsRepo.findPendingRuns(hiddenProviderId);
    const live = pending.filter(
      (run) =>
        run.providerId !== hiddenProviderId && (run.status === "queued" || runSessionRegistry.get(run.id) !== undefined),
    );
    if (live.length === 0) return [];

    const workspaceIds = [
      ...new Set(
        live
          .map((run) => run.workspaceId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const workspaceEntries = await Promise.all(
      workspaceIds.map(
        async (id) => [id, await workspaceService.get(id)] as const,
      ),
    );
    const workspaceById = new Map(workspaceEntries);

    return live.map((run) => {
      const workspace = run.workspaceId
        ? workspaceById.get(run.workspaceId)
        : null;
      return {
        ...run,
        workspace: workspace
          ? { id: workspace.id, name: workspace.name }
          : null,
      };
    });
  },

  /** Newest-touched runs for one account and mode. */
  async listRecentRuns(
    options: RunExperienceOptions,
    hiddenProviderId?: string,
  ): Promise<RecentRunResponse[]> {
    return runsRepo.findRecentRunsByExperience(options, hiddenProviderId);
  },

  listMentionableChats(input: MentionableChatsQuery, hiddenProviderId?: string) {
    return listMentionableChats(input, hiddenProviderId);
  },

  /** For the ReadChat tool, called by the agent of `callerRunId`. */
  readMentionedChat(callerRunId: string, input: ReadChatInput) {
    return readMentionedChat(callerRunId, input);
  },

  pendingApprovals(runId?: string, hiddenProviderId?: string) {
    const pending = listPendingApprovals(runId);
    if (!hiddenProviderId || !pending.length) return pending;
    // The inbox resolves missing descriptors with getById. Never ask an old phone
    // to read an unavailable conversation just to populate the account-wide list.
    const visible = runsRepo.visibleRunIds([...new Set(pending.map(item => item.runId))], hiddenProviderId);
    return pending.filter(item => visible.has(item.runId));
  },

  async listPinnedChats(includeCode = false, hiddenProviderId?: string): Promise<RunResponse[]> {
    return runsRepo.findPinnedChats(ACCOUNT_ID, 100, includeCode, hiddenProviderId);
  },

  async getRunById(id: string, hiddenProviderId?: string): Promise<RunResponse | null> {
    const run = await runsRepo.findRunById(id, hiddenProviderId);
    // Older phones treat a missing run as deletion and discard their queue.
    if (run) assertProviderVisible(run.providerId, hiddenProviderId);
    return run;
  },

  /**
   * Where this run's files live — its workspace root, or the managed directory
   * a workspace-less run executes in. The renderer needs it to resolve the bare
   * filenames agents write into their answers ("report.md"), which have no
   * meaning without a base. Null when the run is gone, or when a developer run
   * somehow has no workspace.
   */
  async getRunExecutionRoot(runId: string): Promise<string | null> {
    assertOwnedRecord("runs", runId);
    const run = await runsRepo.findRunById(runId);
    if (!run) return null;
    if (run.workspaceId) {
      const workspace = await workspaceService.get(run.workspaceId);
      if (workspace) assertOwnedRecord("workspaces", workspace.id);
      return workspace?.rootPath ?? null;
    }
    if (run.mode === "developer") return null;
    return managedRunDir(run.id, run.mode);
  },

  /** The same selected outputs shown by the transcript and Atlas. */
  async listRunOutputFiles(runId: string): Promise<RunOutputFile[]> {
    const executionRoot = await runsService.getRunExecutionRoot(runId);
    const root = executionRoot
      ? await fs.promises.realpath(executionRoot).catch(() => executionRoot)
      : null;
    const rows = await runsService.getOutputArtifacts(runId);
    const files = rows
      .filter((row) => row.metadata?.outputSelected && row.path)
      .map((row) => ({
        fileName: String(row.metadata!.fileName),
        relativePath: root ? path.relative(root, row.path!) : row.path!,
        absolutePath: row.path!,
        size: Number(row.metadata!.byteSize),
        modifiedAt: Number(row.metadata!.modifiedAt),
      }));
    return [
      ...new Map(files.map((file) => [file.absolutePath, file])).values(),
    ];
  },

  async listOutputs(payload: ListRunOutputsPayload): Promise<RunOutputsPage> {
    validateOutputReference(payload?.runId, payload?.artifactId);
    const offset = payload.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid output page");
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Conversation not found");
    const selected = (await runsService.getOutputArtifacts(run.id)).filter((row) => payload.artifactId === undefined || row.id === payload.artifactId);
    const rows = selected.slice(offset, offset + 100);
    const items = (await Promise.all(rows.map((row) => describeRunOutput(run.id, row, !!run.isReplica).catch(() => null)))).filter((row): row is NonNullable<typeof row> => row !== null);
    return { items, nextOffset: offset + rows.length < selected.length ? offset + rows.length : null };
  },

  async readOutputFile(payload: ReadRunOutputPayload) {
    validateOutputReference(payload?.runId, payload?.artifactId);
    if (payload.artifactId === undefined || typeof payload.version !== "string" || !/^[a-f0-9]{64}$/.test(payload.version) ||
      !Number.isSafeInteger(payload.offset) || payload.offset < 0) throw new Error("Invalid output download");
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Conversation not found");
    const key = JSON.stringify([run.id, payload.artifactId, payload.version]);
    let selection = payload.offset === 0 ? undefined : outputReadSelections.get(key);
    if (!selection || selection.expiresAt < Date.now()) {
      const artifact = (await runsService.getOutputArtifacts(run.id)).find((row) => row.id === payload.artifactId);
      if (!artifact) throw new Error("File not found in this conversation's selected outputs");
      const sourcePath = run.isReplica ? await runsService.resolveReplicaFile({ runId: run.id, artifactId: artifact.id }) : artifact.path;
      if (!sourcePath) throw new Error("Output file is unavailable");
      selection = { artifact, sourcePath, replica: !!run.isReplica, expiresAt: Date.now() + 300_000 };
      outputReadSelections.set(key, selection);
      if (outputReadSelections.size > 64) outputReadSelections.delete(outputReadSelections.keys().next().value!);
    }
    selection.expiresAt = Date.now() + 300_000;
    const output = await describeRunOutput(run.id, selection.artifact, selection.replica);
    return readRunOutputChunk(output, selection.sourcePath, payload, selection.replica);
  },

  /**
   * Resolve one bounded Markdown file from a Work/Chat run directory or the
   * current Gemini Code session's visible Antigravity artifacts.
   */
  async readTextFile(payload: ReadRunTextFilePayload): Promise<RunTextFile> {
    const runId = payload.runId?.trim();
    const rawReference = payload.filePath?.trim();
    if (!runId) throw new Error("Run id is required");
    if (!rawReference) throw new Error("File path is required");
    if (rawReference.length > 4096 || rawReference.includes("\0")) {
      throw new Error("Invalid file path");
    }

    const run = await runsRepo.findRunById(runId);
    if (!run) throw new Error("Run not found");
    const antigravityArtifact = run.mode === "developer" && run.providerId === PROVIDER_IDS.antigravity;
    if (run.mode === "developer" && !antigravityArtifact) {
      throw new Error(
        "Markdown preview is only available for Work and Chat runs",
      );
    }

    const reference = stripTextFileLocator(/^file:/i.test(rawReference)
      ? fileURLToPath(rawReference) : decodeFileReference(rawReference));
    if (!isMarkdownPath(reference))
      throw new Error("Only Markdown files can be previewed");

    if (antigravityArtifact) {
      assertOwnedRecord("runs", run.id);
      const artifact = readAntigravityMarkdown(run.sessionId, reference);
      if (artifact) return artifact;
      throw new Error(`File not found: ${path.basename(reference)}`);
    }

    const runRoot = managedRunDir(run.id, run.mode);
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(runRoot);
    } catch {
      throw new Error("Run files are no longer available");
    }

    const direct = path.isAbsolute(reference)
      ? path.resolve(reference)
      : path.resolve(realRoot, reference.replace(/^\.\//, ""));
    const directlyRead = readMarkdownWithinRoot(realRoot, direct);
    if (directlyRead) return directlyRead;

    // Agent-written references can be bare names or carry a stale directory
    // prefix. Mirror the desktop's user-facing fallback inside this run only.
    const located = findMarkdownByBasename(realRoot, reference);
    const fallback = located ? readMarkdownWithinRoot(realRoot, located) : null;
    if (fallback) return fallback;
    throw new Error(`File not found: ${path.basename(reference)}`);
  },

  async getRunsByAccount(
    accountId: string,
    limit?: number,
  ): Promise<RunResponse[]> {
    return runsRepo.findRunsByAccount(accountId, limit);
  },

  async getRunsByWorkspace(
    workspaceId: string,
    options?: WorkspaceRunListOptions,
    hiddenProviderId?: string,
  ): Promise<RunResponse[]> {
    return runsRepo.findRunsByWorkspace(workspaceId, options, hiddenProviderId);
  },

  async getRunsByStatus(
    accountId: string,
    status: RunStatus,
  ): Promise<RunResponse[]> {
    return runsRepo.findRunsByStatus(accountId, status);
  },

  async createRun(payload: CreateRunPayload): Promise<string> {
    assertProviderRunnable(payload.providerId);
    if (payload.sideChatParentId !== undefined) throw new Error("Send a message to start a side chat.");
    if (payload.assistantId) throw new Error("Use the assistant conversation endpoint to create assistant runs");
    if (payload.workspaceId) assertOwnedRecord("workspaces", payload.workspaceId);
    return runsRepo.insertRun(payload);
  },

  // Called by the local desktop with a verified copy of the installed app.
  async createHtmlAppEdit(providerId: HtmlAppEditorId, app: HtmlAppUpdateTarget & { name: string; html: Buffer }) {
    if (providerId !== PROVIDER_IDS.claude && providerId !== PROVIDER_IDS.codex) {
      throw new Error("Select Claude or Codex to edit the app.");
    }
    const target = htmlAppUpdateTarget(app);
    if (!target || !app.html.length || app.html.length > HTML_APP_MAX_BYTES ||
        createHash("sha256").update(app.html).digest("hex") !== target.baseRevision) {
      throw new Error("The installed app version is unavailable.");
    }
    const [provider, settings, spaces] = await Promise.all([
      providersService.getById(providerId), appSettingsService.getSettings(), spaceService.getAll(),
    ]);
    const providerName = providerId === PROVIDER_IDS.claude ? "Claude" : "Codex";
    if (!provider?.isEnabled || provider.kind !== "agent_runtime") throw new Error(`${providerName} is not enabled.`);
    const eligible = spaces.filter((space) => space.accountId === ACCOUNT_ID && !space.isArchived && space.providerId === providerId);
    const space = eligible.find((space) => space.id === settings.activeSpaceId) ?? eligible[0];
    if (!space) throw new Error(`Set up a ${providerName} space to edit the app.`);

    const mode = "work" as const;
    const runId = randomUUID();
    const conversationSettings = resolveConversationSettings(providerId, provider.config,
      composeConfigSnapshot(mode, providerId, null), space.model, undefined, { inheritProviderPermissions: true });
    const configSnapshot = composeConfigSnapshot(mode, providerId, {
      ...conversationSettings.config,
      conversationSettings,
      htmlAppEditRunId: runId,
    });
    await stageHtmlAppEdit(runId, target, app.html);
    const appNameInMarkdown = app.name.replace(/[\\`*_[\]<>~&.:]/g, "\\$&");
    try {
      await runsRepo.insertRun({
        id: runId, accountId: ACCOUNT_ID, spaceId: space.id, providerId, mode,
        model: conversationSettings.model || undefined, title: `Edit ${app.name}`, status: "succeeded",
        configSnapshot: configSnapshot ?? undefined, toolPolicySnapshot: composeToolPolicy(mode, null) ?? undefined,
      }, {
        content: `What would you like to change in ${appNameInMarkdown}?`,
        source: "html_app_edit_welcome",
      });
    } catch (error) {
      removeManagedRunDir(runId, mode);
      throw error;
    }
    emit(CHANNELS.runs.updated, { runId, ts: Date.now() });
    return { runId, spaceId: space.id, providerId, mode, workspaceId: null, collectionId: null };
  },

  async updateRun(id: string, payload: UpdateRunPayload, expectedTarget?: RunTarget, hiddenProviderId?: string): Promise<RunResponse> {
    assertOwnedRecord("runs", id);
    const storedRun = await runsRepo.findRunById(id);
    if (storedRun && Object.keys(payload).some((key) => key !== "title")) {
      assertRunRunnable(storedRun);
    }
    if (storedRun?.assistantId && (payload.model !== undefined || payload.conversationSettings !== undefined || payload.configSnapshot !== undefined || payload.systemPrompt !== undefined || payload.toolPolicySnapshot !== undefined)) throw new Error("Assistant execution profiles are fixed in V1");
    if ("sideChatParentId" in payload) throw new Error("A chat’s parent cannot be changed.");
    if (storedRun?.sideChatParentId && (payload.configSnapshot !== undefined || payload.toolPolicySnapshot !== undefined ||
        payload.systemPrompt !== undefined || payload.sessionId !== undefined)) throw new Error("Side chats are read-only.");
    if ("assistantId" in payload) throw new Error("Conversation assistant identity cannot be changed");
    const patch = { ...payload };
    if (payload.conversationSettings !== undefined) {
      if (!storedRun) throw new Error("Run not found");
      assertProviderVisible(storedRun.providerId, hiddenProviderId);
      assertRunTarget(storedRun, expectedTarget);
      patch.conversationSettings = validateConversationSettings(
        storedRun.providerId,
        payload.conversationSettings,
      );
    }
    if (storedRun?.sideChatParentId && patch.conversationSettings) {
      patch.conversationSettings = readOnlySettings(storedRun.providerId, patch.conversationSettings);
    }
    const updated = await runsRepo.updateRun(id, patch);
    if (!updated) throw new Error("Run not found");
    if (payload.conversationSettings !== undefined || payload.title !== undefined) {
      emit(CHANNELS.runs.updated, { runId: id, ts: Date.now() });
    }
    return updated;
  },

  async renameMobileConversation(payload: { runId: string; title: string }): Promise<RunResponse> {
    const title = typeof payload?.title === "string" ? payload.title.trim() : "";
    if (!title || title.length > 240 || typeof payload?.runId !== "string") {
      throw new Error("Enter a chat title up to 240 characters");
    }
    assertOwnedRecord("runs", payload.runId);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run || run.accountId !== ACCOUNT_ID || run.isArchived) throw new Error("Chat is unavailable");
    return this.updateRun(run.id, { title });
  },

  /** A narrow paired-device write; never changes the active turn or provider defaults. */
  async updateConversationSettings(id: string, settings: ConversationSettings, expectedTarget?: RunTarget, hiddenProviderId?: string): Promise<ConversationSettings> {
    const assistantRun = await runsRepo.findRunById(id);
    if (assistantRun?.assistantId) throw new Error("Assistant execution profiles are fixed in V1");
    if (!settings) throw new Error("Invalid conversation settings");
    const updated = await this.updateRun(id, { conversationSettings: settings }, expectedTarget, hiddenProviderId);
    return conversationSettingsFrom(updated.configSnapshot)!;
  },

  async moveRunToCollection(
    payload: MoveRunToCollectionPayload,
  ): Promise<RunResponse> {
    assertOwnedRecord("runs", payload.runId);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.accountId !== payload.accountId) {
      throw new Error("Run does not belong to this account");
    }
    if (run.mode === "developer") {
      throw new Error("Developer runs cannot belong to a collection");
    }
    const collectionId = await validateCollectionForRun(
      payload.collectionId,
      run.accountId,
      run.mode,
    );
    const updated = await runsRepo.moveToCollection(
      run.id,
      collectionId ?? null,
    );
    if (!updated) throw new Error("Run not found");
    if (!run.workspaceId) {
      await syncCollectionSourceDirectory({
        cwd: managedRunDir(run.id, run.mode),
        accountId: run.accountId,
        collectionId,
      });
    }
    emit("runs:updated", { runId: run.id, ts: Date.now() });
    return updated;
  },

  /** Desktop Code chats share sidebar and workspace-tab pins. Paired clients pin Work and Chat. */
  async setRunPinned(payload: SetRunPinnedPayload, pairedDevice = false, hiddenProviderId?: string): Promise<RunResponse> {
    if (typeof payload?.runId !== "string" || typeof payload.pinned !== "boolean" ||
        typeof payload.accountId !== "string" || (pairedDevice && payload.accountId !== ACCOUNT_ID)) {
      throw new Error("Invalid chat pin request");
    }
    assertOwnedRecord("runs", payload.runId);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.accountId !== payload.accountId) {
      throw new Error("Run does not belong to this account");
    }
    if (run.mode === "developer" && (!run.workspaceId || run.isArchived || run.assistantId || run.sideChatParentId)) {
      throw new Error("Only active workspace chats can be pinned in Code");
    }
    assertProviderVisible(run.providerId, hiddenProviderId);
    if (pairedDevice && (run.isArchived || run.assistantId || !["work", "chat", "developer"].includes(run.mode))) {
      throw new Error("This chat cannot be pinned");
    }
    const updated = await runsRepo.setPinned(
      run.id,
      payload.pinned ? new Date() : null,
    );
    if (!updated) throw new Error("Run not found");
    emit("runs:updated", { runId: run.id, ts: Date.now() });
    return updated;
  },

  async startRun(id: string): Promise<RunResponse> {
    return this.updateRun(id, { status: "running", startedAt: new Date() });
  },

  async completeRun(id: string): Promise<RunResponse> {
    return this.updateRun(id, { status: "succeeded", endedAt: new Date() });
  },

  async failRun(id: string, error: string): Promise<RunResponse> {
    return this.updateRun(id, {
      status: "failed",
      endedAt: new Date(),
      lastError: error,
    });
  },

  async cancelRun(id: string): Promise<RunResponse> {
    return this.updateRun(id, { status: "canceled", endedAt: new Date() });
  },

  async deleteRun(id: string): Promise<void> {
    return transitionRecord(recordKey("run", id), "delete", async () => {
      assertOwnedRecord("runs", id);
      const run = await runsRepo.findRunById(id);
      if (!run) throw new Error("Run not found");
      assertRunCanRetire(id);
      const family = await retireChatFamily(run, "delete");
      const staged: ReturnType<typeof stageRecordStorage>[] = [];
      try {
        if (run.mode !== "developer") staged.push(stageRecordStorage(path.dirname(managedRunDir(id, run.mode))));
        for (const chat of family) {
          staged.push(stageRecordStorage(managedRunImageDir(chat.id)));
          staged.push(stageRecordStorage(managedPiSessionDir(chat.id)));
        }
        await runsRepo.deleteRun(id);
      } catch (error) {
        if (await runsRepo.findRunById(id)) {
          await restoreRecordStorage(staged, error);
          throw error;
        }
      }
      await finishRecordDeletion(recordKey("run", id), async () => {
        maintainConversationShares();
        for (const storage of staged) storage.commit();
        await pruneUnreferencedAttachments();
      });
    });
  },

  /** Delete every run of a workspace (project removal cleanup). */
  async deleteRunsByWorkspace(workspaceId: string): Promise<void> {
    await this.assertWorkspaceCanRetire(workspaceId);
    const parents = await runsRepo.findRunIdsByWorkspaceId(workspaceId, true);
    for (const runId of parents) await this.deleteRun(runId);
  },

  async deleteRunsByAssistant(accountId: string, assistantId: string): Promise<void> {
    const runIds = await runsRepo.findRunIdsByAssistant(accountId, assistantId);
    for (const runId of runIds) {
      assertRunCanRetire(runId);
      if (isRecordTransitioning(recordKey("run", runId))) throw new Error("Wait for this Mate’s conversation changes to finish.");
    }
    for (const runId of runIds) await this.deleteRun(runId);
  },

  async assertWorkspaceCanRetire(workspaceId: string): Promise<void> {
    const runIds = await runsRepo.findRunIdsByWorkspaceId(workspaceId);
    for (const runId of runIds) {
      assertRunCanRetire(runId);
      if (isRecordTransitioning(recordKey("run", runId))) throw new Error("Wait for this workspace's run archive, restore or deletion to finish.");
    }
  },

  async archiveRun(id: string): Promise<RunResponse> {
    return transitionRecord(recordKey("run", id), "archive", async () => {
      assertOwnedRecord("runs", id);
      const run = await runsRepo.findRunById(id);
      if (!run) throw new Error("Run not found");
      assertRunCanRetire(id);
      if (run.isArchived) return run;
      await retireChatFamily(run, "archive");
      const archived = await runsRepo.archiveRun(id);
      if (!archived) throw new Error("Run not found");
      return archived;
    });
  },

  async unarchiveRun(id: string): Promise<RunResponse> {
    return transitionRecord(recordKey("run", id), "restore", async () => {
      assertOwnedRecord("runs", id);
      const run = await runsRepo.findRunById(id);
      if (!run) throw new Error("Run not found");
      if (run.workspaceId) {
        assertRecordAvailable(recordKey("workspace", run.workspaceId));
        const workspace = await workspaceService.get(run.workspaceId);
        if (workspace) assertOwnedRecord("workspaces", workspace.id);
        if (!workspace) {
          throw new Error("Cannot restore a run whose workspace was deleted");
        }
        if (workspace.isArchived) {
          throw new Error("Unarchive the workspace before restoring this run");
        }
        assertRecordAvailable(recordKey("project", workspace.projectId));
      } else if (run.mode === "developer") {
        throw new Error("Cannot restore a developer run without a workspace");
      }
      let detachCollection = false;
      if (run.collectionId) {
        const collection = await collectionsService.get({
          id: run.collectionId,
          accountId: run.accountId,
        });
        if (!collection || collection.isArchived) {
          detachCollection = true;
        }
      }
      assertRunCanRetire(id);
      if (!run.isArchived) return run;
      await retireChatFamily(run, "unarchive");
      const unarchived = await runsRepo.unarchiveRun(id, { detachCollection });
      if (!unarchived) throw new Error("Run not found");
      return unarchived;
    });
  },

  // ─── Run Context Operations ───
  async getContextByRun(runId: string): Promise<RunContextResponse[]> {
    return runsRepo.findContextByRun(runId);
  },

  async addContext(payload: CreateRunContextPayload): Promise<number> {
    assertOwnedRecord("runs", payload.runId);
    return runsRepo.insertContext(payload);
  },

  async removeContext(id: number): Promise<void> {
    assertOwnedRecord("run_context", id);
    await runsRepo.deleteContext(id);
  },

  // ─── Run Artifact Operations ───
  /** Return just the original answer, even if the user has since continued this chat. */
  async getInitialReply(runId: string): Promise<string> {
    const turns = await runsRepo.findTurnsByRun(runId);
    const first = turns[0];
    if (!first || first.status !== "completed") return "";
    const artifacts = runsRepo.findOutputArtifactKeys(runId).filter(row =>
      !row.metadata?.interrupted && !row.metadata?.streaming && row.metadata?.messagePhase !== "commentary");
    const reply = deliverableReplies({ artifacts, turns, terminal: true }).find(item => item.key === `turn:${first.id}`);
    if (!reply) return "";
    const messages = await Promise.all(reply.messages.map(async parts => {
      const rows = await Promise.all(parts.map(part => runsRepo.findArtifactById(part.id)));
      return rows.map(row => row?.content).join("");
    }));
    return messages.join("\n\n").trim();
  },

  async getOutputArtifacts(runId: string): Promise<RunArtifactResponse[]> {
    const run = await runsRepo.findRunById(runId);
    if (!run) return [];
    return run.isReplica ? replicaArtifacts(runId, await runsRepo.findArtifactsByRun(runId)).filter((row) => row.metadata?.outputSelected) : selectedOutputArtifacts(run);
  },
  async snapshotBridgeOutputs(runId: string): Promise<void> {
    if (!bridgeService.isRunning()) return;
    const run = await runsRepo.findRunById(runId);
    if (!run || run.isReplica) return;
    const roots = [await runsService.getRunExecutionRoot(runId), path.join(getBackendRuntime().getPath("userData"), "generated-images", runId)].filter((root): root is string => !!root);
    if (run.providerId === "codex" && run.sessionId && /^[\w-]+$/.test(run.sessionId)) roots.push(path.join(os.homedir(), ".codex", "generated_images", run.sessionId));
    const grouped = new Map<number, unknown[]>();
    for (const output of (await selectedOutputArtifacts(run)).slice(0, 48)) {
      const anchor = output.metadata?.outputAnchor as { id?: number } | undefined;
      if (typeof anchor?.id !== "number" || !output.path) continue;
      const source = await runsRepo.findArtifactById(anchor.id);
      if (!source || source.runId !== runId || source.metadata?.bridgeOutputs) continue;
      const blobRef = await bridgeService.captureOutput(output.path, roots, null);
      const snapshots = grouped.get(anchor.id) ?? [];
      snapshots.push({ path: output.path, kind: output.kind, metadata: output.metadata, ...(blobRef ? { blobRef } : {}) });
      grouped.set(anchor.id, snapshots);
    }
    for (const [anchorId, outputs] of grouped) await runsRepo.recordBridgeOutputs(runId, anchorId, outputs);
  },
  async resolveReplicaFile(payload: ResolveArtifactPathPayload): Promise<string> {
    if (!payload || typeof payload.runId !== "string" || !payload.runId ||
        (payload.artifactId === undefined) === (payload.sourcePath === undefined) ||
        payload.artifactId !== undefined && !Number.isSafeInteger(payload.artifactId) ||
        payload.sourcePath !== undefined && (typeof payload.sourcePath !== "string" || payload.sourcePath.length > 8192)) throw new Error("Invalid replica file reference");
    const run = await runsRepo.findRunById(payload.runId);
    if (!run?.isReplica) throw new Error("This file is not a replica");
    const artifacts = replicaArtifacts(run.id, await runsRepo.findArtifactsByRun(run.id));
    const normalize = (value: string) => path.posix.normalize(stripTextFileLocator(decodeFileReference(value)).replace(/\\/g, "/"));
    const reference = payload.sourcePath === undefined ? undefined : normalize(payload.sourcePath);
    const matches = artifacts.filter((row) => {
      if (payload.artifactId !== undefined) return row.id === payload.artifactId;
      const file = row.metadata?.bridgeSourcePath ?? row.path ?? row.metadata?.path;
      if (typeof file !== "string" || !reference) return false;
      const source = normalize(file);
      return source === reference || !/^(?:\/|[A-Za-z]:\/|\.\.\/)/.test(reference) && source.endsWith(`/${reference}`);
    });
    const artifact = matches.length === 1 ? matches[0] : undefined;
    if (!artifact) throw new Error("File not found in this conversation's selected outputs");
    const sourceId = artifact.metadata?.bridgeSourceArtifactId;
    return typeof sourceId === "number"
      ? bridgeService.resolveFile("run_artifacts", sourceId, "metadata", String(artifact.metadata?.bridgeSourcePath))
      : bridgeService.resolveFile("run_artifacts", artifact.id);
  },
  async registerDeliverable(runId: string, reference: string, role: OutputRole = "deliverable") {
    assertOwnedRecord("runs", runId);
    const run = await runsRepo.findRunById(runId);
    if (!run || run.status !== "running") throw new Error("Deliverables require an active conversation");
    if (run.mode === "chat") throw new Error("Deliverables can only be registered in Code or Work mode");
    if (!["deliverable", "working", "preview"].includes(role)) throw new Error("Invalid output role");
    const turn = await runsRepo.findActiveTurnByRun(runId);
    if (!turn) throw new Error("No active turn to register this file");
    const root = await runsService.getRunExecutionRoot(runId);
    const candidate = resolveOutputFilePath(reference, root);
    if (!candidate) throw new Error("Supply a local output file path");
    const extension = path.extname(candidate).slice(1).toLowerCase();
    const image = OUTPUT_IMAGE_EXTENSIONS.has(extension);
    if (!image && !Object.prototype.hasOwnProperty.call(OUTPUT_DOCUMENT_TYPES, extension) && !outputMediaMimeType(extension)) throw new Error("Unsupported output file type");
    const roots = [root, path.join(getBackendRuntime().getPath("userData"), "generated-images", runId)];
    if (run.providerId === "codex" && run.sessionId && /^[\w-]+$/.test(run.sessionId))
      roots.push(path.join(os.homedir(), ".codex", "generated_images", run.sessionId));
    const stats = await fs.promises.lstat(candidate);
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error("Output must be a regular file");
    if (stats.size === 0 || stats.size > OUTPUT_FILE_MAX_BYTES) throw new Error("Output must be nonempty and at most 100 MiB");
    const real = await fs.promises.realpath(candidate);
    const allowedRoots = await Promise.all(roots.map((value) => value ? fs.promises.realpath(value).catch(() => null) : null));
    if (!allowedRoots.some((value) => value && real !== value && isWithin(value, real))) throw new Error("Output is outside this conversation's directories");
    if ((await runsRepo.findActiveTurnByRun(runId))?.id !== turn.id) throw new Error("The conversation turn has changed");
    const previous = runsRepo.findOutputArtifactKeys(runId).filter((row) => row.path === real && row.metadata?.turnId === turn.id).at(-1);
    if (previous?.metadata?.outputRole === role) return { artifactId: previous.id, path: real, role };
    const artifactId = await runsRepo.insertArtifact({ runId, kind: image ? "image" : "document", path: real,
      metadata: { source: "mains_deliverable", turnId: turn.id, outputRole: role, path: real,
        fileName: path.basename(real), byteSize: stats.size, docType: OUTPUT_DOCUMENT_TYPES[extension] } });
    emit(CHANNELS.runs.eventPersisted, { runId, ts: Date.now() });
    return { artifactId, path: real, role };
  },

  async registerApp(runId: string, displayName: string, reference: string) {
    assertOwnedRecord("runs", runId);
    const run = await runsRepo.findRunById(runId);
    if (!run || run.status !== "running" || run.isReplica) throw new Error("Registering an app requires an active conversation");
    if (run.mode === "chat") throw new Error("Apps can only be registered in Code or Work mode");
    const turn = await runsRepo.findActiveTurnByRun(runId);
    if (!turn) throw new Error("No active turn to register this app");
    const name = displayName.trim().replace(/\s+/g, " ");
    if (!name || name.length > 120) throw new Error("Supply a short name for the app");
    const entry = await resolveRunAppEntry(await runsService.getRunExecutionRoot(runId), reference);
    const file = await fs.promises.open(entry, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    let revision: string;
    try {
      const stats = await file.stat();
      if (!stats.isFile()) throw new Error("The app entry must be a regular file");
      if (!stats.size || stats.size > HTML_APP_MAX_BYTES) throw new Error("The app entry must be nonempty and at most 10 MiB");
      const bytes = await file.readFile();
      if (!bytes.length || bytes.length > HTML_APP_MAX_BYTES) throw new Error("The app entry must be nonempty and at most 10 MiB");
      revision = createHash("sha256").update(bytes).digest("hex");
    } finally {
      await file.close();
    }
    if ((await runsRepo.findActiveTurnByRun(runId))?.id !== turn.id) throw new Error("The conversation turn has changed");

    const existing = runsRepo.findOutputArtifactKeys(runId).find((row) =>
      row.metadata?.source === HTML_APP_ARTIFACT_SOURCE && row.metadata.turnId === turn.id &&
      row.metadata.appName === name && row.path === entry && row.contentHash === revision,
    );
    if (existing) return { artifactId: existing.id, name };
    const artifactId = await runsRepo.insertArtifact({
      runId, kind: "file", path: entry, content: name, contentHash: revision,
      metadata: { source: HTML_APP_ARTIFACT_SOURCE, turnId: turn.id, appName: name, fileName: path.basename(entry) },
    });
    emit(CHANNELS.runs.eventPersisted, { runId, ts: Date.now() });
    return { artifactId, name };
  },

  async describeRegisteredApp({ runId, artifactId }: PreviewHtmlAppPayload) {
    if (typeof runId !== "string" || !runId || !Number.isSafeInteger(artifactId) || artifactId <= 0) {
      throw new Error("Invalid app preview reference");
    }
    assertOwnedRecord("runs", runId);
    const [run, artifact] = await Promise.all([runsRepo.findRunById(runId), runsRepo.findArtifactById(artifactId)]);
    if (
      !run || run.isReplica || !artifact || artifact.runId !== runId ||
      artifact.kind !== "file" || artifact.metadata?.source !== HTML_APP_ARTIFACT_SOURCE ||
      typeof artifact.metadata.appName !== "string" || !artifact.path ||
      !isHtmlAppRevision(artifact.contentHash)
    ) throw new Error("Registered app not found in this conversation");
    const edit = await readHtmlAppEdit(run);
    const update = edit && artifact.path === path.join(await fs.promises.realpath(managedRunDir(run.id, "work")), HTML_APP_EDIT_ENTRY)
      ? edit : undefined;
    return { entry: artifact.path, name: artifact.metadata.appName, revision: artifact.contentHash, ...(update ? { update } : {}) };
  },

  async resolveRegisteredApp(payload: PreviewHtmlAppPayload) {
    const registered = await this.describeRegisteredApp(payload);
    const root = await this.getRunExecutionRoot(payload.runId);
    const entry = await resolveRunAppEntry(root, registered.entry);
    return { ...registered, entry };
  },

  async getHistoryPage(payload: ReadRunHistoryPayload, hiddenProviderId?: string) {
    validateHistoryRequest(payload);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Conversation not found");
    assertProviderVisible(run.providerId, hiddenProviderId);
    const page = runsRepo.findHistoryPage(payload);
    const result = {
      ...page,
      artifacts: annotateAssistantTaskPrompts(run.id, await selectedArtifacts(run, page.artifacts, page)),
    };
    if (payload.profile === "mobile") {
      // Keep priorSession for fork safety even when the device cannot show the provider.
      for (const { metadata } of result.turns) {
        if (metadata && (metadata.handoffProviderId === hiddenProviderId || !isProviderId(metadata.handoffProviderId))) {
          delete metadata.handoffProviderId;
        }
      }
      // Deliverable discovery may hydrate images that the bounded repo query
      // omitted. Pixels are loaded through readImage, never in a transcript page.
      result.artifacts = result.artifacts.map((artifact) => ({ ...artifact, blobData: null }));
      if (Buffer.byteLength(JSON.stringify(result)) > mobileHistoryLimits(payload).bytes) {
        throw new Error("Conversation page exceeds the mobile data limit");
      }
    }
    return result;
  },

  async readHistoryContent(payload: ReadRunHistoryContentPayload) {
    validateHistoryContentRequest(payload);
    const result = runsRepo.findHistoryContent(payload);
    if (!result) throw new Error("Content not found in this conversation");
    return result;
  },

  async getToolOutput(runId: string, toolId: number) {
    if (
      typeof runId !== "string" ||
      !runId ||
      !Number.isSafeInteger(toolId) ||
      toolId <= 0
    )
      throw new Error("Invalid tool call");
    const result = runsRepo.findToolOutput(runId, toolId);
    if (!result) throw new Error("Tool call not found in this conversation");
    return result;
  },

  async getArtifactsByRun(
    runId: string,
    sinceId?: number,
  ): Promise<RunArtifactResponse[]> {
    const run = await runsRepo.findRunById(runId);
    if (!run) return [];
    const selected = await selectedArtifacts(
      run,
      await runsRepo.findArtifactsByRun(runId),
    );
    // Return selected outputs with every delta, including an earlier candidate
    // that became deliverable when the turn completed. Identity stays stable.
    return sinceId === undefined
      ? selected
      : selected.filter(
          (row) => row.metadata?.outputSelected || row.id > sinceId,
        );
  },

  /**
   * An image artifact's pixels, sized for a phone. The desktop's renderer reads
   * image files off the disk through a signed protocol; a paired device has no
   * disk and only its socket, so the bytes go over that — after `nativeImage`
   * has shrunk them to a screen's worth. Always JPEG: this is a chat preview,
   * not the file.
   */
  async readArtifactImage(
    payload: ReadArtifactImagePayload,
  ): Promise<ArtifactImage> {
    const artifact =
      payload.artifactId < 0 && payload.runId
        ? (await runsService.getArtifactsByRun(payload.runId)).find(
            (row) => row.id === payload.artifactId,
          )
        : await runsRepo.findArtifactById(payload.artifactId);
    if (!artifact) throw new Error("Artifact not found");
    if (payload.runId && artifact.runId !== payload.runId) throw new Error("Artifact not found in this conversation");
    if (artifact.kind !== "image") throw new Error("Not an image artifact");
    // The adapters record where the file is in the metadata, not the column.
    let filePath =
      artifact.path ??
      (typeof artifact.metadata?.path === "string"
        ? artifact.metadata.path
        : null);
    const run = await runsRepo.findRunById(artifact.runId);
    if (run?.isReplica) filePath = await runsService.resolveReplicaFile({ runId: run.id, artifactId: artifact.id });
    const bytes =
      artifact.blobData ??
      (filePath && fs.existsSync(filePath) ? fs.readFileSync(filePath) : null);
    if (!bytes) throw new Error("Image file is missing");
    const maxSide = Math.min(
      Math.max(payload.maxSide ?? ARTIFACT_IMAGE_MAX_SIDE, 128),
      ARTIFACT_IMAGE_MAX_SIDE,
    );
    const preview = await getBackendRuntime().imagePreview?.resize(
      bytes,
      maxSide,
    );
    if (!preview) {
      // If the host cannot decode this format, phones can still receive
      // bounded original bytes for formats they decode themselves.
      const ext = (filePath ?? "").split(".").pop()?.toLowerCase() ?? "";
      const mime = RAW_IMAGE_MIMES[ext];
      if (!mime) throw new Error("Unsupported image format");
      if (bytes.length > ARTIFACT_IMAGE_RAW_LIMIT)
        throw new Error("Image is too large to send");
      return {
        mime,
        base64: bytes.toString("base64"),
        width: null,
        height: null,
      };
    }
    return {
      mime: preview.mime,
      base64: preview.bytes.toString("base64"),
      width: preview.width,
      height: preview.height,
    };
  },

  readAttachmentImage(
    payload: ReadAttachmentImagePayload,
  ): Promise<ArtifactImage> {
    return readAttachmentImage(payload);
  },

  async resolveAttachmentPath(
    payload: ResolveAttachmentPathPayload,
  ): Promise<string> {
    return (await resolveRunAttachment(payload.runId, payload.attachmentId))
      .path;
  },

  listRunAttachmentFiles,
  listRunAttachmentRecords,
  describeAttachmentFile,
  readAttachmentChunk,

  async readAttachmentFile(
    payload: ResolveAttachmentPathPayload,
  ): Promise<AttachmentFile> {
    const { attachment, path: sourcePath } = await resolveRunAttachment(
      payload.runId,
      payload.attachmentId,
    );
    return {
      attachmentId: attachment.id,
      name: attachment.name,
      type: attachment.type,
      mimeType: attachment.mimeType,
      byteSize: attachment.byteSize,
      base64: (await fs.promises.readFile(sourcePath)).toString("base64"),
    };
  },

  async addArtifact(payload: CreateRunArtifactPayload): Promise<number> {
    assertOwnedRecord("runs", payload.runId);
    return runsRepo.insertArtifact(payload);
  },

  async ensureAssistantTaskArtifact(runId: string, assignmentId: string) {
    const run = await runsRepo.findRunById(runId);
    if (!run || run.isArchived || run.isReplica) return;
    if (await runsRepo.findAssistantTaskArtifact(runId, assignmentId)) return;
    await runsRepo.insertArtifact({ runId, kind: "report", content: "Assistant request", metadata: { source: "assistant_assignment", assignmentId } });
    emit(CHANNELS.runs.eventPersisted, { runId, ts: Date.now() });
  },

  async removeArtifact(id: number): Promise<void> {
    assertOwnedRecord("run_artifacts", id);
    await runsRepo.deleteArtifact(id);
  },

  // ─── Tool Call Operations ───
  async getToolCallsByRun(
    runId: string,
    sinceUpdatedAt?: Date,
  ): Promise<ToolCallResponse[]> {
    return runsRepo.findToolCallsByRun(runId, sinceUpdatedAt);
  },

  async addToolCall(payload: CreateToolCallPayload): Promise<number> {
    if (payload.runId) assertOwnedRecord("runs", payload.runId);
    return runsRepo.insertToolCall(payload);
  },

  async updateToolCall(
    id: number,
    payload: UpdateToolCallPayload,
  ): Promise<void> {
    assertOwnedRecord("tool_calls", id);
    assertNoPlanDecisionPatch(payload);
    await runsRepo.updateToolCall(id, payload);
  },

  // ─── Composite Read ───
  async getRunDetails(runId: string, hiddenProviderId?: string): Promise<RunDetailsResponse | null> {
    const run = await this.getRunById(runId, hiddenProviderId);
    if (!run) return null;
    const [context, artifacts, toolCalls, turns] = await Promise.all([
      runsRepo.findContextByRun(runId),
      runsRepo.findArtifactsByRun(runId),
      runsRepo.findToolCallsByRun(runId),
      runsRepo.findTurnsByRun(runId),
    ]);
    return {
      run,
      context,
      artifacts: await selectedArtifacts(run, artifacts),
      toolCalls,
      turns,
    };
  },

  // ─── Orchestrators ───

  /**
   * Start a new run. Validates provider+workspace, creates the run row,
   * persists initial context, then spawns a RunSession wired to the adapter.
   * The session owns the lifecycle from here on; this method returns immediately.
   */
  async executeRun(payload: StartRunPayload, hiddenProviderId?: string, origin: RunOrigin = "background"): Promise<StartRunResponse> {
    const sideChat = payload.sideChatParentId !== undefined;
    if (sideChat) {
      const reference = await sideChatContext(payload, hiddenProviderId);
      payload = { ...payload, initialContext: [reference, ...(payload.initialContext ?? [])],
        configSnapshot: undefined, additionalDirectories: [], systemPrompt: undefined };
    }
    const assistant = payload.assistantId ? assistantsService.requireForWork(payload.assistantId, payload.accountId) : null;
    if (assistant) payload = { ...payload, providerId: assistant.providerId, spaceId: assistant.spaceId, mode: payload.mode ?? "work", model: assistant.model, collectionId: undefined, conversationSettings: assistant.conversationSettings, systemPrompt: undefined, configSnapshot: { ...assistant.conversationSettings.config, conversationSettings: assistant.conversationSettings }, toolPolicySnapshot: undefined };
    assertProviderVisible(payload.providerId, hiddenProviderId);
    assertProviderRunnable(payload.providerId);
    // Before anything is written: a refused attachment must leave no run behind.
    const uploads = sanitizeRunAttachments(
      payload.attachments,
      await browserCaptureDir(),
    );
    const runId = payload.reservedRunId ?? generateRunId();
    if (!/^[\w-]{1,150}$/.test(runId)) throw new Error("Invalid reserved run identity");
    if (payload.reservedRunId && await runsRepo.findRunById(runId)) throw new Error("Reserved run already exists; inspect it instead of starting again");
    const releaseResponse = claimRunResponse(runId);
    try {
      const provider = await providersService.getById(payload.providerId);
      if (!provider) {
        throw new Error(`Provider "${payload.providerId}" not found`);
      }
      if (!provider.isEnabled) {
        throw new Error(`Provider "${provider.displayName}" is not enabled`);
      }
      if (provider.kind !== "agent_runtime") {
        throw new Error(
          `Provider "${provider.displayName}" is not an agent runtime`,
        );
      }

      const {
        spaceId: resolvedSpaceId,
        mode: spaceMode,
        space,
      } = assistant ? { spaceId: assistant.spaceId, mode: payload.mode ?? "work", space: assistant.spaceSnapshot } : await resolveRunMode(payload.spaceId);
      if (!resolvedSpaceId || !space) {
        throw new Error("A valid space is required to start a run");
      }
      if (space.accountId !== payload.accountId) {
        throw new Error("Space does not belong to this account");
      }
      if (space.providerId !== payload.providerId) {
        throw new Error("Space does not use the selected provider");
      }
      const mode = payload.mode === undefined ? spaceMode : payload.mode;
      if (!isModeId(mode)) throw new Error("Invalid run mode");
      const atlasImage = payload.atlasImage === true || payload.configSnapshot?.atlasImage === true;
      if (atlasImage && (mode !== "work" || assistant || payload.atlasPageId || payload.configSnapshot?.atlasPageId ||
        payload.providerId !== PROVIDER_IDS.codex)) {
        throw new Error("Atlas image creation requires a Codex Work conversation");
      }
      if (!providerSupportsMode(payload.providerId, mode)) {
        throw new Error(
          `Provider "${provider.displayName}" does not support ${mode} mode`,
        );
      }
      const atlasPage = resolveAtlasPageContext(
        payload.accountId,
        mode,
        payload.atlasPageId,
        payload.configSnapshot?.atlasPageId,
      );
      let workspace: Awaited<ReturnType<typeof workspaceService.get>> = null;
      if (mode === "developer") {
        if (!payload.workspaceId) {
          throw new Error("Developer runs require a workspace");
        }
        workspace = await workspaceService.get(payload.workspaceId);
      if (workspace) assertOwnedRecord("workspaces", workspace.id);
        if (!workspace) {
          throw new Error(`Workspace "${payload.workspaceId}" not found`);
        }
        if (workspace.accountId !== payload.accountId) {
          throw new Error("Workspace does not belong to this account");
        }
        assertWorkspaceCanExecute(workspace);
      } else if (payload.workspaceId) {
        throw new Error("Work and Chat runs do not use a workspace");
      }
      const collectionId = await validateCollectionForRun(
        payload.collectionId,
        payload.accountId,
        mode,
      );
      const providerMode = sideChat ? "chat" : mode;
      const baseInstructions = composeExtraInstructions(
        providerMode,
        space?.systemPrompt,
      );
      // Persist the *composed* values — the run row records what actually ran.
      // Pin Claude's selected output style when the chat is created. A later
      // provider-settings change must not restyle an existing conversation.
      const providerOutputStyle =
        payload.providerId === PROVIDER_IDS.claude &&
        typeof provider.config?.outputStyle === "string"
          ? { outputStyle: provider.config.outputStyle }
          : {};
      let conversationSettings = resolveConversationSettings(
        payload.providerId,
        provider.config,
        composeConfigSnapshot(providerMode, payload.providerId, payload.configSnapshot),
        payload.model,
        payload.conversationSettings,
        { inheritProviderPermissions: payload.configSnapshot?.sandboxMode === undefined },
      );
      if (sideChat) conversationSettings = readOnlySettings(payload.providerId, conversationSettings);
      const configSnapshot = normalizeAdditionalDirectories(
        composeConfigSnapshot(providerMode, payload.providerId, {
          ...(assistant ? { assistantId: assistant.id, assistantSkillTool: true, assistantSkillCreatorTool: true } : {}),
          ...providerOutputStyle,
          ...(payload.configSnapshot ?? {}),
          ...(atlasImage ? { atlasImage: true } : {}),
          ...conversationSettings.config,
          conversationSettings,
          ...(atlasPage ? { atlasPageId: atlasPage.id } : {}),
          ...(payload.additionalDirectories !== undefined
            ? { additionalDirectories: payload.additionalDirectories }
            : {}),
        }),
        payload.providerId,
      );
      const toolPolicy = composeToolPolicy(providerMode, payload.toolPolicySnapshot);
      const mentions = prepareAssistantMentions({ accountId: payload.accountId, mode: providerMode, assistantId: assistant?.id ?? null, prompt: payload.goal, promptId: payload.clientPromptId,
        context: { initialContext: prepareChatMentions(payload.initialContext, payload.accountId, payload.sideChatParentId), contextFiles: payload.contextFiles, contextIssues: payload.contextIssues, contextSignals: payload.contextSignals, contextSkills: payload.contextSkills } });
      payload = { ...payload, clientPromptId: mentions.promptId, initialContext: mentions.items };
      const execution = resolveRunExecution({ runId, mode, workspace });
      if (workspace && !sideChat) {
        await workspaceService.update(workspace.id, { status: "in_progress" });
      }
      if (payload.sideChatParentId) assertRecordAvailable(recordKey("run", payload.sideChatParentId));

      await runsRepo.insertRun({
        sideChatParentId: payload.sideChatParentId,
        id: runId,
        assistantId: assistant?.id,
        accountId: payload.accountId,
        workspaceId: workspace?.id,
        collectionId,
        spaceId: resolvedSpaceId,
        providerId: payload.providerId,
        mode,
        model: conversationSettings.model || undefined,
        goal: payload.goal,
        status: "running",
        systemPrompt: payload.systemPrompt,
        configSnapshot: configSnapshot ?? undefined,
        toolPolicySnapshot: toolPolicy ?? undefined,
      });
      await runsRepo.updateRun(runId, { startedAt: new Date() });
      if (!sideChat && !assistant) recordWorktreeLaunch(runId, workspace, payload.worktreeAttemptId);
      if (assistant) {
        const welcome = assistantsService.welcome(assistant.id, payload.accountId);
        if (welcome?.runId === runId && welcome.question && welcome.answer !== null) {
          await runsRepo.insertArtifact({ runId, kind: "report", content: welcome.question.profileSetup?.saved ? welcome.question.idleMessage : welcome.question.question + (welcome.wasSkipped ? `\n\n${welcome.question.idleMessage}` : ""),
            metadata: { source: "assistant_welcome", question: welcome.question, skipped: welcome.wasSkipped } });
        }
      }
      const attachments = await prepareRunAttachments(runId, uploads);
      payload.initialContext = withAssistantMentionFiles(payload.initialContext, attachments ?? []);

      const projectInstructions = await buildCollectionSourceInstructions({
        runId,
        accountId: payload.accountId,
        collectionId,
        cwd: execution.workspaceId ? null : execution.cwd,
      });
      const extraInstructions = joinInstructions(
        baseInstructions,
        await buildAssistantInstructions(runId, assistant?.id, payload.accountId, payload.goal, configSnapshot),
        projectInstructions,
        sideChat ? null : workspaceSetupInstructions(workspace),
        atlasPage?.instructions ?? null,
      );

      await saveRunContext(runId, payload.initialContext);

      if (workspace) {
        const fresh = await workspaceService.get(workspace.id);
        if (!fresh) throw new Error("Run workspace no longer exists");
        assertWorkspaceCanExecute(fresh);
      }
      const session = createRunSession({
        onTurnClosed: runsService.snapshotBridgeOutputs,
        runId,
        accountId: payload.accountId,
        providerId: payload.providerId,
        // The main agent owns the worktree diff and undo history.
        execution: sideChat ? { ...execution, workspaceId: null } : execution,
        initialPromptContent: payload.goal,
        initialTurnMetadata: payload.providerTurnLineage
          ? providerTurnLineageMetadata(payload.providerTurnLineage)
          : undefined,
      });

      const adapter = createWorkAdapter(provider);
      // A message can be attachments alone. Their names are then all there is to go by.
      const files = payload.goal.trim() ? [] : (uploads ?? []).map(({ name }): StartRunContextItem => ({ kind: "file", ref: name }));
      generateRunTitle(runId, adapter, provider, payload.goal, [...(payload.initialContext ?? []), ...files]);

      const runPromise = adapter.startRun(
        {
          runId,
          accountId: payload.accountId,
          execution,
          goal: payload.goal,
          interactive: origin === "interactive",
          clientPromptId: payload.clientPromptId,
          providerTurnLineage: payload.providerTurnLineage,
          model: conversationSettings.model || undefined,
          systemPrompt: payload.systemPrompt,
          mode: providerMode,
          mateApprovalMode: assistant?.codexApprovalMode,
          ...(sideChat ? sideChatTools : mateToolSelection(assistant)),
          extraInstructions,
          context: payload.initialContext as WorkRunContextItem[] | undefined,
          toolPolicy,
          configSnapshot,
          attachments,
          contextIssues: payload.contextIssues,
          contextSignals: payload.contextSignals,
          contextFiles: payload.contextFiles,
          skills: payload.contextSkills,
        },
        (event: WorkRunEvent) =>
          session
            .project(event)
            .catch((err) =>
              console.error(`[RunsService] project failed for ${runId}:`, err),
            ),
      );

      wireSessionCompletion(runPromise, session);

      return { runId };
    } catch (error) {
      await handlePreSessionFailure(runId, error);
      throw error;
    } finally { releaseResponse(); }
  },

  /**
   * Run a code review. Same shape as executeRun, but uses adapter.reviewRun
   * (with adapter.startRun as fallback). Workspace status transitions to in_review.
   */
  async executeReview(payload: ReviewRunPayload): Promise<StartRunResponse> {
    const runId = generateRunId();
    const releaseResponse = claimRunResponse(runId);
    try {
      const provider = await providersService.getById(payload.providerId);
      if (!provider) {
        throw new Error(`Provider "${payload.providerId}" not found`);
      }
      if (!provider.isEnabled) {
        throw new Error(`Provider "${provider.displayName}" is not enabled`);
      }
      if (provider.kind !== "agent_runtime") {
        throw new Error(
          `Provider "${provider.displayName}" is not an agent runtime`,
        );
      }

      // Reviews are a Developer-mode surface: they feed the review/finding
      // rows and the git ceremony the other modes hide, and the review request
      // carries no mode harness. Check the caller's effective mode before
      // changing the workspace. Older callers still use the Space default.
      const { spaceId: resolvedSpaceId, mode: spaceMode } = await resolveRunMode(
        payload.spaceId,
      );
      const mode = payload.mode === undefined ? spaceMode : payload.mode;
      if (mode !== "developer") {
        throw new Error("Code review is only available in Developer spaces");
      }

      const workspace = await workspaceService.get(payload.workspaceId);
      if (workspace) assertOwnedRecord("workspaces", workspace.id);
      if (!workspace) {
        throw new Error(`Workspace "${payload.workspaceId}" not found`);
      }
      assertWorkspaceCanExecute(workspace);

      await workspaceService.update(payload.workspaceId, {
        status: "in_review",
      });

      const goalDescription = `Review ${
        payload.target.type === "uncommittedChanges"
          ? "uncommitted changes"
          : payload.target.type === "baseBranch"
            ? `changes vs ${payload.target.branch ?? "base branch"}`
            : payload.target.type === "commit"
              ? `commit ${payload.target.sha ?? ""}`
              : "code changes"
      }`;

      const conversationSettings = resolveConversationSettings(
        payload.providerId,
        provider.config,
        payload.configSnapshot,
        payload.model,
        payload.conversationSettings,
        { inheritProviderPermissions: payload.configSnapshot?.sandboxMode === undefined },
      );
      const configSnapshot = composeConfigSnapshot(mode, payload.providerId, {
        ...payload.configSnapshot,
        ...conversationSettings.config,
        conversationSettings,
      });

      await runsRepo.insertRun({
        id: runId,
        accountId: payload.accountId,
        workspaceId: payload.workspaceId,
        spaceId: resolvedSpaceId,
        providerId: payload.providerId,
        mode,
        model: conversationSettings.model || undefined,
        goal: goalDescription,
        status: "running",
        systemPrompt: payload.systemPrompt,
        // Composed, not raw: developer's harness adds nothing, but the caller's
        // snapshots still get validated and normalized here rather than sitting
        // on the row until continueRun's compose rejects them mid-resume.
        configSnapshot: configSnapshot ?? undefined,
        toolPolicySnapshot:
          composeToolPolicy(mode, payload.toolPolicySnapshot) ?? undefined,
      });
      await runsRepo.updateRun(runId, { startedAt: new Date() });

      if (workspace) {
        const fresh = await workspaceService.get(workspace.id);
        if (!fresh) throw new Error("Run workspace no longer exists");
        assertWorkspaceCanExecute(fresh);
      }
      const session = createRunSession({
        onTurnClosed: runsService.snapshotBridgeOutputs,
        runId,
        accountId: payload.accountId,
        providerId: payload.providerId,
        execution: { cwd: workspace.rootPath, workspaceId: workspace.id },
        initialPromptContent: goalDescription,
      });

      const adapter = createWorkAdapter(provider);

      const eventCallback = (event: WorkRunEvent) =>
        session
          .project(event)
          .catch((err) =>
            console.error(
              `[RunsService] project failed for review run ${runId}:`,
              err,
            ),
          );

      let runPromise: Promise<WorkRunResult>;
      if (adapter.reviewRun) {
        runPromise = adapter.reviewRun(
          {
            runId,
            accountId: payload.accountId,
            execution: { cwd: workspace.rootPath, workspaceId: workspace.id },
            target: payload.target,
            model: conversationSettings.model || undefined,
            configSnapshot,
          },
          eventCallback,
        );
      } else {
        // Fallback: use startRun with a review goal text
        runPromise = adapter.startRun(
          {
            runId,
            accountId: payload.accountId,
            execution: { cwd: workspace.rootPath, workspaceId: workspace.id },
            goal: "review code changes in this workspace",
            mode: "developer",
            interactive: true,
            model: conversationSettings.model || undefined,
            configSnapshot,
            systemPrompt: payload.systemPrompt,
          },
          eventCallback,
        );
      }

      wireSessionCompletion(runPromise, session);

      return { runId };
    } catch (error) {
      await handlePreSessionFailure(runId, error);
      throw error;
    } finally { releaseResponse(); }
  },

  /**
   * Continue a previously-completed run, resuming the adapter session.
   * Un-finalizes the run row, recovers the turn counter from existing turns,
   * spawns a new RunSession (with seedTurnIndex so turns continue from the right index).
   */
  async continueRun(payload: ContinueRunPayload, hiddenProviderId?: string, origin: RunOrigin = "background", pairedDevice = false): Promise<ContinueRunResponse> {
    assertOwnedRecord("runs", payload.runId);
    assertRecordAvailable(recordKey("run", payload.runId));
    const { runId, accountId, message } = payload;
    let additionalContext = payload.additionalContext;
    const releaseResponse = claimRunResponse(runId);
    try {
      // Preconditions must not mark someone else's live turn failed.
      const existing = await runsRepo.findRunById(runId);
      if (!existing) throw new Error("Run not found");
      if (existing.accountId !== accountId)
        throw new Error("Run does not belong to this account");
      assertProviderVisible(existing.providerId, hiddenProviderId);
      assertRunTarget(existing, payload.expectedTarget);
      if (pairedDevice && payload.clientUserMessageId && !payload.expectedTarget &&
          !existing.sessionId && existing.configSnapshot?.handoffPending === true) {
        throw new Error("The conversation changed providers. Review your queued message on an updated iPhone.");
      }
      assertRunRunnable(existing);
      assertSideChatAvailable(existing);
      const sideChat = !!existing.sideChatParentId;
      const providerMode = sideChat ? "chat" : existing.mode;
      const mentions = prepareAssistantMentions({ accountId, mode: providerMode, assistantId: existing.assistantId ?? null, prompt: message, promptId: payload.clientPromptId, fallbackPromptId: payload.clientUserMessageId,
        context: { initialContext: prepareChatMentions(additionalContext, accountId), contextFiles: payload.contextFiles, contextIssues: payload.contextIssues, contextSignals: payload.contextSignals, contextSkills: payload.contextSkills } });
      additionalContext = mentions.items;
      payload = { ...payload, clientPromptId: mentions.promptId };
      if (existing.workspaceId) assertRecordAvailable(recordKey("workspace", existing.workspaceId));
      assertRunCanContinue(existing, runSessionRegistry.get(runId)?.phase, realtimeConnections.has(runId));
      if (payload.asyncQuestionReply) await assertAsyncQuestionCanReply(runId, payload.asyncQuestionReply);
      const fromPlanDecision = assertPlanContinuationCurrent(runId, payload.clientUserMessageId);
      const uploads = sanitizeRunAttachments(
        payload.attachments,
        await browserCaptureDir(),
      );
      const atlasPage = resolveAtlasPageContext(
        accountId,
        existing.mode,
        payload.atlasPageId,
        existing.configSnapshot?.atlasPageId,
      );
      let continuationStarted = false;
      try {
        const run = await runsRepo.findRunById(runId);
        if (!run) throw new Error("Run not found");
        if (run.accountId !== accountId) {
          throw new Error("Run does not belong to this account");
        }

        const provider = await providersService.getById(run.providerId);
        if (!provider) {
          throw new Error(`Provider "${run.providerId}" not found`);
        }
        if (!provider.isEnabled) {
          throw new Error(`Provider "${provider.displayName}" is not enabled`);
        }

        const workspace = run.workspaceId
          ? await workspaceService.get(run.workspaceId)
          : null;
        if (run.workspaceId && !workspace) {
          throw new Error("Run workspace no longer exists");
        }
        if (workspace) {
          assertWorkspaceCanExecute(workspace);
        }
        const execution = resolveRunExecution({
          runId,
          mode: run.mode,
          workspace,
        });

        const adapter = createWorkAdapter(provider);
        if (!adapter.continueRun) {
          throw new Error("Provider does not support session resumption");
        }
        const appEdit = await readHtmlAppEdit(run);
        const startHandoff = !run.sessionId && run.configSnapshot?.handoffPending === true;
        const startSession = startHandoff || (!!appEdit && !run.sessionId);
        const handoffContext = startHandoff ? await inPlaceHandoffContext(run, workspace) : undefined;
        if (!startSession && adapter.canResumeSession) {
          const canResume = await adapter.canResumeSession(runId);
          if (!canResume) {
            throw new Error("Session cannot be resumed (not found or expired)");
          }
        }

        if (payload.asyncQuestionReply) await assertAsyncQuestionCanReply(runId, payload.asyncQuestionReply);
        assertPlanContinuationCurrent(runId, payload.clientUserMessageId);

        const attachments = await prepareRunAttachments(
          runId,
          uploads,
          payload.clientUserMessageId,
        );

        const existingTurns = await runsRepo.findTurnsByRun(runId);
        const hasForkHistory = runsRepo.hasForkHistory(runId);
        const seedTurnIndex = existingTurns.reduce(
          (max, t) => Math.max(max, t.turnIndex),
          -1,
        );
        const previousModel = latestKnownModel(existingTurns, run.model);
        const assistant = run.assistantId ? assistantsService.require(run.assistantId, accountId) : null;
        let conversationSettings = resolveConversationSettings(
          run.providerId,
          provider.config,
          run.configSnapshot,
          payload.model ?? previousModel,
          assistant?.conversationSettings ?? payload.conversationSettings ??
            (payload.model
              ? {
                  model: payload.model,
                  config: resolveConversationSettings(
                    run.providerId,
                    provider.config,
                    run.configSnapshot,
                    previousModel,
                  ).config,
                }
              : undefined),
        );

        const planExit = PLAN_EXIT_SETTINGS[run.providerId as keyof typeof PLAN_EXIT_SETTINGS];
        if (assertPlanContinuationCurrent(runId, payload.clientUserMessageId) && planExit &&
            conversationSettings.config[planExit.key] === planExit.planValue) {
          conversationSettings.config = { ...conversationSettings.config, [planExit.key]: planExit.nextValue };
        }
        if (sideChat) conversationSettings = readOnlySettings(run.providerId, conversationSettings);
        const toolPolicy = composeToolPolicy(providerMode, run.toolPolicySnapshot);
        const configSnapshot = normalizeAdditionalDirectories(
          composeConfigSnapshot(providerMode, run.providerId, {
            ...(run.configSnapshot ?? {}),
            ...conversationSettings.config,
            conversationSettings,
            ...(atlasPage ? { atlasPageId: atlasPage.id } : {}),
            ...(sideChat ? { additionalDirectories: [] } : payload.additionalDirectories !== undefined
              ? { additionalDirectories: payload.additionalDirectories }
              : {}),
          }),
          run.providerId,
        );

        if (workspace && !sideChat) {
          await workspaceService.update(workspace.id, {
            status: "in_progress",
          });
        }

        await runsRepo.updateRun(
          runId,
          {
            status: "running",
            ...(!run.goal && (startSession || hasForkHistory) ? { goal: message } : {}),
            startedAt: new Date(),
            endedAt: null,
            lastError: null,
            configSnapshot: configSnapshot ?? undefined,
            toolPolicySnapshot: toolPolicy ?? undefined,
          },
          { preserveConversationSettings: !!payload.conversationSettings },
        );

        additionalContext = withAssistantMentionFiles(additionalContext, attachments ?? []);
        const projectInstructions = await buildCollectionSourceInstructions({
          runId,
          accountId,
          collectionId: run.collectionId,
          cwd: execution.workspaceId ? null : execution.cwd,
        });

        await saveRunContext(runId, additionalContext);

        if (workspace) {
          const fresh = await workspaceService.get(workspace.id);
          if (!fresh) throw new Error("Run workspace no longer exists");
          assertWorkspaceCanExecute(fresh);
        }

        if (handoffContext) additionalContext = [handoffContext, ...(additionalContext ?? [])];

        // Complete every awaited preparation before registering the native
        // session; Stop/dismiss must still be able to retire this decision.
        const space = run.assistantId ? assistantsService.require(run.assistantId, run.accountId).spaceSnapshot : await findSpaceForRun(run.spaceId);
        const request: Omit<WorkRunRequest, "goal"> = {
          runId,
          accountId,
          execution,
          interactive: origin === "interactive" || fromPlanDecision,
          providerTurnLineage: payload.providerTurnLineage,
          // Keep the application delivery identity across provider requests.
          clientPromptId: payload.clientPromptId ?? payload.clientUserMessageId,
          model: conversationSettings.model || undefined,
          systemPrompt: run.systemPrompt,
          mode: providerMode,
          mateApprovalMode: assistant?.codexApprovalMode,
          ...(sideChat ? sideChatTools : mateToolSelection(assistant)),
          extraInstructions: joinInstructions(
            composeExtraInstructions(providerMode, space?.systemPrompt),
            await buildAssistantInstructions(runId, run.assistantId, accountId, message, configSnapshot),
            projectInstructions,
            sideChat ? null : workspaceSetupInstructions(workspace),
            atlasPage?.instructions ?? null,
            appEdit ? HTML_APP_EDIT_INSTRUCTIONS : null,
          ),
          toolPolicy,
          configSnapshot,
          context: additionalContext as WorkRunContextItem[] | undefined,
          attachments,
          contextIssues: payload.contextIssues,
          contextSignals: payload.contextSignals,
          contextFiles: payload.contextFiles,
          skills: payload.contextSkills,
        };
        if (payload.asyncQuestionReply) {
          await assertAsyncQuestionCanReply(runId, payload.asyncQuestionReply);
          assertAsyncQuestionDecisionCurrent(runId, payload.asyncQuestionReply);
        }
        assertPlanContinuationCurrent(runId, payload.clientUserMessageId);
        const session = createRunSession({
          onTurnClosed: runsService.snapshotBridgeOutputs,
          runId,
          accountId,
          providerId: run.providerId,
          execution: sideChat ? { ...execution, workspaceId: null } : execution,
          initialPromptContent: message,
          initialTurnMetadata: payload.providerTurnLineage
            ? providerTurnLineageMetadata(payload.providerTurnLineage)
            : undefined,
          seedTurnIndex,
        });

        let acceptInput: () => void = () => {};
        const inputAccepted = new Promise<void>((resolve) => {
          acceptInput = resolve;
        });
        const waitForInput =
          !startSession && !!payload.clientUserMessageId &&
          supportsProviderSteering(run.providerId);
        const onEvent = (event: WorkRunEvent) => waitForInput
          ? session.project(event)
          : session.project(event).catch((err) => console.error(`[RunsService] project failed for ${runId}:`, err));
        const runPromise = startSession
          ? adapter.startRun({ ...request, goal: message }, onEvent)
          : adapter.continueRun({
              ...request,
              message,
              ...(hasForkHistory ? { hasForkHistory: true } : {}),
              asyncQuestionReply: payload.asyncQuestionReply,
              ...(waitForInput ? {
                clientUserMessageId: payload.clientUserMessageId,
                onInputAccepted: async () => { acceptInput(); },
              } : {}),
            }, onEvent);

        continuationStarted = true;
        wireSessionCompletion(runPromise, session);
        if (waitForInput) {
          await Promise.race([
            inputAccepted,
            runPromise.then((result) => {
              throw new Error(
                result.summary || "The provider did not accept the queued message.",
              );
            }),
          ]);
        }

        return { runId, resumed: true };
      } catch (error) {
        if (!continuationStarted) await handlePreSessionFailure(runId, error);
        throw error;
      }
    } finally {
      releaseResponse();
    }
  },

  async compactContext(payload: RunCompactContextPayload, hiddenProviderId?: string): Promise<void> {
    const { runId, accountId } = payload;
    assertOwnedRecord("runs", runId);
    assertRecordAvailable(recordKey("run", runId));
    const release = claimRunResponse(runId);
    try {
      const run = await runsRepo.findRunById(runId);
      if (!run || run.accountId !== accountId) throw new Error("Conversation not found.");
      assertProviderVisible(run.providerId, hiddenProviderId);
      assertSideChatAvailable(run);
      assertRunTarget(run, payload.expectedTarget);
      if (run.providerId !== PROVIDER_IDS.codex || !run.sessionId) {
        throw new Error("Context compaction requires an existing Codex conversation.");
      }
      assertRunCanContinue(run, runSessionRegistry.get(runId)?.phase, realtimeConnections.has(runId));

      const provider = await providersService.getById(run.providerId);
      if (!provider?.isEnabled) throw new Error("Codex is disabled.");
      const adapter = createWorkAdapter(provider);
      if (!adapter.compactContext) throw new Error("This provider does not support context compaction.");
      const workspace = run.workspaceId ? await workspaceService.get(run.workspaceId) : null;
      if (run.workspaceId && !workspace) throw new Error("Run workspace no longer exists.");
      if (workspace) {
        assertOwnedRecord("workspaces", workspace.id);
        assertRecordAvailable(recordKey("workspace", workspace.id));
        assertWorkspaceCanExecute(workspace);
      }
      const execution = resolveRunExecution({ runId, mode: run.mode, workspace });
      const assistant = run.assistantId ? assistantsService.require(run.assistantId, accountId) : null;
      let conversationSettings = resolveConversationSettings(run.providerId, provider.config, run.configSnapshot, run.model, assistant?.conversationSettings);
      if (run.sideChatParentId) conversationSettings = readOnlySettings(run.providerId, conversationSettings);
      const request = {
        runId, execution, sessionId: run.sessionId, mode: run.sideChatParentId ? "chat" as const : run.mode,
        model: conversationSettings.model || undefined,
        configSnapshot: { ...run.configSnapshot, ...conversationSettings.config },
        mateApprovalMode: assistant?.codexApprovalMode,
        ...(run.sideChatParentId ? sideChatTools : mateToolSelection(assistant)),
      };
      assertRecordAvailable(recordKey("run", runId));

      await runsRepo.updateRun(runId, { status: "running", startedAt: new Date(), endedAt: null, lastError: null });
      const session = createRunSession({ runId, accountId, providerId: run.providerId,
        execution: run.sideChatParentId ? { ...execution, workspaceId: null } : execution });
      wireSessionCompletion(adapter.compactContext(request, (event) => session.project(event)), session);
    } finally {
      release();
    }
  },

  async steerRun(payload: RunSteerPayload, hiddenProviderId?: string): Promise<RunSteerResponse> {
    assertOwnedRecord("runs", payload.runId);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.accountId !== payload.accountId)
      throw new Error("Run does not belong to this account");
    assertProviderVisible(run.providerId, hiddenProviderId);
    assertRunTarget(run, payload.expectedTarget);
    if (run.isArchived)
      throw new Error(RUN_INPUT_ERRORS.archived);
    if (!supportsProviderSteering(run.providerId))
      throw new Error("This provider does not support steering.");
    const activeSession = runSessionRegistry.get(run.id);
    if (!canSteerRun(run.status, activeSession?.phase)) {
      throw new Error(RUN_INPUT_ERRORS.noActiveTurn);
    }
    if (!payload.clientUserMessageId || typeof payload.message !== "string")
      throw new Error("Invalid message.");
    if (payload.additionalContext?.some(item => item.metadata?.source === "assistant_mention"))
      throw new Error("Send a Mate request in the next turn.");
    const context = prepareChatMentions(payload.additionalContext, run.accountId);
    const uploads = sanitizeRunAttachments(
      payload.attachments,
      await browserCaptureDir(),
    );
    const provider = await providersService.getById(run.providerId);
    if (!provider?.isEnabled) throw new Error("The provider is not enabled.");
    const adapter = createWorkAdapter(provider);
    if (!adapter.steerRun)
      throw new Error("This provider does not support steering.");
    const attachments = await prepareRunAttachments(
      run.id,
      uploads,
      payload.clientUserMessageId,
    );
    if (payload.asyncQuestionReply) await assertAsyncQuestionCanReply(run.id, payload.asyncQuestionReply);
    // ReadChat checks the saved mention, and the agent can call it as soon as the message arrives.
    await saveRunContext(run.id, context?.filter((item) => item.metadata?.source === CHAT_MENTION_SOURCE));
    if (runSessionRegistry.get(run.id) !== activeSession || !canSteerRun(run.status, activeSession?.phase)) {
      throw new Error(RUN_INPUT_ERRORS.turnChanged);
    }
    if (payload.asyncQuestionReply) assertAsyncQuestionDecisionCurrent(run.id, payload.asyncQuestionReply);
    const { turnId } = await adapter.steerRun({
      runId: run.id,
      message: payload.message,
      clientUserMessageId: payload.clientUserMessageId,
      asyncQuestionReply: payload.asyncQuestionReply,
      attachments,
      context,
      contextIssues: payload.contextIssues,
      contextFiles: payload.contextFiles,
      contextSignals: payload.contextSignals,
      skills: payload.contextSkills,
    });
    return { runId: run.id, turnId };
  },

  decidePlan(payload: PlanDecisionPayload) {
    assertOwnedRecord("runs", payload.runId);
    return decidePlan(payload, this);
  },

  answerAsyncQuestions(payload: AnswerAsyncQuestionsPayload) {
    assertOwnedRecord("runs", payload.runId);
    return answerAsyncQuestions(payload, this);
  },

  dismissAsyncQuestions(payload: DismissAsyncQuestionsPayload) {
    assertOwnedRecord("runs", payload.runId);
    return dismissAsyncQuestions(payload);
  },

  async getFollowUpSuggestion(runId: string, turnId: number): Promise<string | null> {
    if (typeof runId !== "string" || !Number.isSafeInteger(turnId) || turnId <= 0) return null;
    const source = await findFollowUpSource(runId, turnId);
    if (!source) return null;
    const provider = await providersService.getById(PROVIDER_IDS.codex);
    if (!provider?.isEnabled || provider.config?.followUpSuggestions === false) return null;
    const suggestion = await createWorkAdapter(provider).suggestFollowUp?.(source.threadId, source.providerTurnId);
    if (!suggestion) return null;
    const current = await findFollowUpSource(runId, turnId);
    return current?.threadId === source.threadId && current.providerTurnId === source.providerTurnId ? suggestion : null;
  },

  async getInputStatus(
    payload: RunInputStatusPayload,
  ): Promise<{ accepted: boolean }> {
    assertOwnedRecord("runs", payload.runId);
    const run = await runsRepo.findRunById(payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.accountId !== payload.accountId)
      throw new Error("Run does not belong to this account");
    const artifacts = await runsRepo.findArtifactsByRun(run.id);
    if (
      artifacts.some(
        (artifact) =>
          artifact.metadata?.clientUserMessageId ===
          payload.clientUserMessageId,
      )
    ) {
      return { accepted: true };
    }
    // An already recorded input remains acknowledged across a handoff. Never
    // reconstruct a missing input using a different provider's session.
    assertRunTarget(run, payload.input?.expectedTarget);
    const provider = await providersService.getById(run.providerId);
    const adapter = provider ? createWorkAdapter(provider) : undefined;
    const result = (await adapter?.getInputStatus?.(
      run.id,
      payload.clientUserMessageId,
      run.sessionId ?? undefined,
    )) ?? { accepted: false };
    // A native fork retains the parent's input IDs. A match in that prefix
    // cannot acknowledge or recreate an input in this chat.
    if (result.accepted && result.turnId && artifacts.some(({ metadata }) =>
      metadata?.forkHistory === true && metadata.forkTurnId === result.turnId)) {
      return { accepted: false };
    }
    if (result.accepted && payload.input) {
      const input = payload.input;
      const delivery = result.delivery ?? payload.delivery;
      const uploads = sanitizeRunAttachments(
        input.attachments,
        await browserCaptureDir(),
      );
      const attachments = await prepareRunAttachments(
        run.id,
        uploads,
        payload.clientUserMessageId,
      );
      await emitUserPromptArtifact(
        async (event) => {
          if (
            event.type === "artifact" &&
            (await insertRunInputArtifact(run.id, event))
          ) {
            emit(CHANNELS.runs.eventPersisted, { runId: run.id });
          }
        },
        input.message,
        {
          runId: run.id,
          clientUserMessageId: payload.clientUserMessageId,
          providerTurnId: result.turnId,
          asyncQuestionReply: input.asyncQuestionReply,
          ...(delivery ? { delivery } : {}),
          attachments,
          context: input.additionalContext,
          contextIssues: input.contextIssues,
          contextSignals: input.contextSignals,
          contextFiles: input.contextFiles,
          contextSkills: input.contextSkills,
        },
      );
    }
    return { accepted: result.accepted };
  },

  /** A fork opens idle unless the caller explicitly submitted a first prompt. */
  async forkRun(payload: ForkRunPayload, hiddenProviderId?: string): Promise<ForkRunResponse> {
    assertOwnedRecord("runs", payload.sourceRunId);
    const { sourceRunId, accountId, lastTurnId, lastMessageArtifactId } = payload;
    if (payload.message !== undefined && typeof payload.message !== "string") throw new Error("Invalid fork message.");
    // Pre-idle clients sent this fixed UI placeholder on every fork. Never
    // submit it to a model, even when an older phone issues the command.
    const message = !payload.message?.trim() || payload.message === "Continue from where this session left off."
      ? undefined : payload.message;
    if (lastTurnId !== undefined && (typeof lastTurnId !== "string" || !lastTurnId.trim() ||
        lastTurnId.length > 512 || message !== undefined)) {
      throw new Error("Select a completed reply to fork without a message.");
    }
    if (lastMessageArtifactId !== undefined && (!Number.isSafeInteger(lastMessageArtifactId) ||
        lastMessageArtifactId <= 0 || lastTurnId !== undefined || message !== undefined)) {
      throw new Error("Select one completed Claude reply to fork without a message.");
    }
    if (message === undefined && (payload.attachments?.length || payload.additionalContext?.length)) {
      throw new Error("Send attachments and context with the first message in the new chat.");
    }
    const additionalContext = prepareChatMentions(payload.additionalContext, accountId);
    const uploads = message === undefined ? [] : sanitizeRunAttachments(payload.attachments, await browserCaptureDir());
    const newRunId = generateRunId();
    // Hold the source still while taking both the provider and display snapshots.
    const releaseResponse = claimRunResponse(message === undefined ? sourceRunId : newRunId);
    try {
      const sourceRun = await runsRepo.findRunById(sourceRunId);
      if (!sourceRun) throw new Error("Source run not found");
      if (sourceRun.accountId !== accountId) {
        throw new Error("Source run does not belong to this account");
      }
      assertProviderVisible(sourceRun.providerId, hiddenProviderId);
      assertRunTarget(sourceRun, payload.expectedTarget);
      assertRunRunnable(sourceRun);
      if (sourceRun.sideChatParentId) throw new Error("Start a new side chat from the original conversation.");
      if (message === undefined) {
        assertRecordAvailable(recordKey("run", sourceRunId));
        assertRunCanContinue(sourceRun, runSessionRegistry.get(sourceRunId)?.phase, realtimeConnections.has(sourceRunId));
        if (lastTurnId !== undefined && sourceRun.providerId !== PROVIDER_IDS.codex) {
          throw new Error("This provider cannot fork from an earlier reply.");
        }
        if (lastMessageArtifactId !== undefined && (sourceRun.providerId !== PROVIDER_IDS.claude || !sourceRun.sessionId)) {
          throw new Error("Select a saved Claude conversation to fork from an earlier reply.");
        }
      }

      const provider = await providersService.getById(sourceRun.providerId);
      if (!provider) {
        throw new Error(`Provider "${sourceRun.providerId}" not found`);
      }
      if (!provider.isEnabled) {
        throw new Error(`Provider "${provider.displayName}" is not enabled`);
      }

      const atlasPage = resolveAtlasPageContext(
        accountId,
        sourceRun.mode,
        undefined,
        sourceRun.configSnapshot?.atlasPageId,
      );
      const workspace = sourceRun.workspaceId
        ? await workspaceService.get(sourceRun.workspaceId)
        : null;
      if (sourceRun.workspaceId && !workspace) {
        throw new Error("Source run workspace no longer exists");
      }
      if (workspace) {
        assertWorkspaceCanExecute(workspace);
      }

      const adapter = createWorkAdapter(provider);
      if (message === undefined ? !adapter.forkIdleSession : !adapter.forkRun) {
        throw new Error("Provider does not support session forking");
      }
      if (adapter.canResumeSession) {
        const canResume = await adapter.canResumeSession(sourceRunId);
        if (!canResume) {
          throw new Error(
            "Source session cannot be forked (not found or expired)",
          );
        }
      }

      const sourceTurns = await runsRepo.findTurnsByRun(sourceRunId);
      const history = message === undefined
        ? runsRepo.readForkHistory(sourceRun, sourceTurns, lastTurnId, lastMessageArtifactId) : undefined;
      const assistant = sourceRun.assistantId ? assistantsService.require(sourceRun.assistantId, accountId) : null;
      const conversationSettings = resolveConversationSettings(
        sourceRun.providerId,
        provider.config,
        sourceRun.configSnapshot,
        latestKnownModel(history?.turns ?? sourceTurns, sourceRun.model),
        assistant?.conversationSettings,
      );
      const sourceModel = conversationSettings.model || undefined;

      if (workspace && message !== undefined) {
        await workspaceService.update(workspace.id, { status: "in_progress" });
      }

      const toolPolicy = composeToolPolicy(
        sourceRun.mode,
        sourceRun.toolPolicySnapshot,
      );
      const configSnapshot = composeConfigSnapshot(
        sourceRun.mode,
        sourceRun.providerId,
        {
          ...sourceRun.configSnapshot,
          ...conversationSettings.config,
          conversationSettings,
        },
      );

      const branch = {
        id: newRunId,
        assistantId: sourceRun.assistantId ?? undefined,
        accountId,
        workspaceId: sourceRun.workspaceId ?? undefined,
        collectionId: sourceRun.collectionId ?? undefined,
        spaceId: sourceRun.spaceId ?? undefined,
        providerId: sourceRun.providerId,
        mode: sourceRun.mode,
        model: sourceModel,
        systemPrompt: sourceRun.systemPrompt ?? undefined,
        configSnapshot: configSnapshot ?? undefined,
        toolPolicySnapshot: toolPolicy ?? undefined,
      };
      if (message === undefined) {
        if (!history || !adapter.forkIdleSession) throw new Error("Provider does not support idle forks");
        if (!history.messages.length && sourceRun.providerId === PROVIDER_IDS.cursor) {
          throw new Error("Cursor needs a saved conversation to fork.");
        }
        const execution = resolveRunExecution({ runId: newRunId, mode: sourceRun.mode, workspace });
        try {
          const fork = await adapter.forkIdleSession({
            runId: newRunId, sourceRunId, accountId, execution, lastTurnId,
            ...(history.claudeReply && { claudeReply: { ...history.claudeReply, sessionId: sourceRun.sessionId! } }),
            model: sourceModel, mode: sourceRun.mode, toolPolicy, configSnapshot,
            mateApprovalMode: assistant?.codexApprovalMode,
            ...mateToolSelection(assistant),
          });
          if ((!fork.sessionId && sourceRun.providerId !== PROVIDER_IDS.cursor) ||
              (fork.sessionId && fork.sessionId === sourceRun.sessionId)) {
            throw new Error("The provider did not create an independent session.");
          }
          if (workspace) {
            const fresh = await workspaceService.get(workspace.id);
            if (!fresh) throw new Error("Run workspace no longer exists");
            assertRecordAvailable(recordKey("workspace", workspace.id));
            assertWorkspaceCanExecute(fresh);
          }
          const current = await runsRepo.findRunById(sourceRunId);
          if (!current || current.sessionId !== sourceRun.sessionId) throw new Error("The source session changed during the fork.");
          assertRecordAvailable(recordKey("run", sourceRunId));
          assertRunCanContinue(current, runSessionRegistry.get(sourceRunId)?.phase, realtimeConnections.has(sourceRunId));
          const label = formatRunLabel(sourceRun);
          await runsRepo.insertRun({
            ...branch, status: "succeeded", model: fork.model || sourceModel,
            title: label ? `Fork of ${label.slice(0, 100)}` : "Forked chat",
          }, { sourceRunId, sessionId: fork.sessionId, history });
        } catch (error) {
          if (!workspace) removeManagedRunDir(newRunId, sourceRun.mode);
          throw error;
        }
        emit(CHANNELS.runs.updated, { runId: newRunId, ts: Date.now() });
        return { runId: newRunId, sourceRunId };
      }

      if (!adapter.forkRun) throw new Error("Provider does not support session forking");
      await runsRepo.insertRun({ ...branch, goal: message, status: "running" });

      runsRepo.inheritAttachmentRefs(sourceRunId, newRunId);
      const attachments = await prepareRunAttachments(newRunId, uploads);

      const execution = resolveRunExecution({
        runId: newRunId,
        mode: sourceRun.mode,
        workspace,
      });

      const projectInstructions = await buildCollectionSourceInstructions({
        runId: newRunId,
        accountId,
        collectionId: sourceRun.collectionId,
        cwd: execution.workspaceId ? null : execution.cwd,
      });
      await saveRunContext(newRunId, additionalContext);

      if (workspace) {
        const fresh = await workspaceService.get(workspace.id);
        if (!fresh) throw new Error("Run workspace no longer exists");
        assertWorkspaceCanExecute(fresh);
      }
      const session = createRunSession({
        onTurnClosed: runsService.snapshotBridgeOutputs,
        runId: newRunId,
        accountId,
        providerId: sourceRun.providerId,
        execution,
        initialPromptContent: message,
      });

      generateRunTitle(newRunId, adapter, provider, message);

      // The fork inherits the source run's harness wholesale — same mode
      // snapshot, same composed policy/config (the fork row copied them).
      const sourceSpace = assistant?.spaceSnapshot ?? await findSpaceForRun(sourceRun.spaceId);

      const runPromise = adapter.forkRun(
        {
          runId: newRunId,
          interactive: true,
          sourceRunId,
          accountId,
          execution,
          message,
          // Fork from the model that handled the latest source turn, not the
          // model the source happened to start with.
          model: sourceModel,
          mode: sourceRun.mode,
          mateApprovalMode: assistant?.codexApprovalMode,
          ...mateToolSelection(assistant),
          extraInstructions: joinInstructions(
            composeExtraInstructions(sourceRun.mode, sourceSpace?.systemPrompt),
            await buildAssistantInstructions(newRunId, sourceRun.assistantId, accountId, message, configSnapshot),
            projectInstructions,
            workspaceSetupInstructions(workspace),
            atlasPage?.instructions ?? null,
          ),
          toolPolicy,
          configSnapshot,
          context: additionalContext as
            | WorkRunContextItem[]
            | undefined,
          attachments,
        },
        (event: WorkRunEvent) =>
          session
            .project(event)
            .catch((err) =>
              console.error(
                `[RunsService] project failed for forked run ${newRunId}:`,
                err,
              ),
            ),
      );

      wireSessionCompletion(runPromise, session);

      return { runId: newRunId, sourceRunId };
    } catch (error) {
      if (message !== undefined) await handlePreSessionFailure(newRunId, error);
      throw error;
    } finally { releaseResponse(); }
  },

  /**
   * Abort a running run. Signals the adapter via the session; cleanup happens
   * on the completion path (session.finalize). Edge case: if the DB says
   * running but no live session is registered (process restart), write
   * status="canceled" directly.
   */
  async abortRun(runId: string): Promise<void> {
    assertOwnedRecord("runs", runId);
    retireAnswer(runId);
    const run = await runsRepo.findRunById(runId);
    if (!run) throw new Error("Run not found");
    if (run.status !== "running" && run.status !== "queued") {
      throw new Error(`Run is not running (status: ${run.status})`);
    }

    const session = runSessionRegistry.get(runId);
    if (session) {
      await session.abort();
      return;
    }

    // No live session to abort, for one of two reasons: the run never started
    // (queued), or the process restarted mid-run and the DB row outlived its
    // session. Both cancel the row directly — the background-runs dock offers
    // stop on either, and neither has anything left to interrupt.
    await runsRepo.updateRun(runId, {
      status: "canceled",
      endedAt: new Date(),
      lastError:
        run.status === "queued"
          ? "Run canceled before it started"
          : "Run had no live session (likely process restart mid-run)",
    });
    broadcastStatusChangedPreSession(runId, "canceled");
  },

  // ─── Session inspection / deletion ───
  async canResumeRun(runId: string): Promise<boolean> {
    const run = await runsRepo.findRunById(runId);
    if (!run || run.isReplica || isLegacyCursorImageRun(run)) return false;

    // Can only resume runs that completed (succeeded, failed, or canceled)
    if (run.status === "running" || run.status === "queued") {
      return false;
    }

    const provider = await providersService.getById(run.providerId);
    if (!provider) return false;
    if (!run.sessionId && (run.configSnapshot?.handoffPending === true || await readHtmlAppEdit(run))) {
      return provider.isEnabled && !run.isArchived;
    }

    const adapter = createWorkAdapter(provider);
    if (!adapter.canResumeSession) return false;

    return adapter.canResumeSession(runId);
  },

  async getTurnsByRun(runId: string): Promise<RunTurnResponse[]> {
    return runsRepo.findTurnsByRun(runId);
  },

  async getTurnChangesDiff(
    runId: string,
    turnId: number,
  ): Promise<RunTurnChangesDiffResponse | null> {
    return runsRepo.findTurnChanges(runId, turnId);
  },

  /**
   * Reverse-apply one turn's stored patch to its workspace. Refused while the
   * run is live (the agent may be editing the same files), when a parallel
   * run wrote one of its files during the turn (`shared`), and when any file
   * the turn touched has moved on since — `git apply --check` decides that,
   * and a failed check writes nothing. See CONTEXT.md "turn changes".
   */
  async undoTurnChanges(
    runId: string,
    turnId: number,
  ): Promise<RunTurnChangesSummary> {
    assertOwnedRecord("runs", runId);
    return runTurnUndo(runId, turnId, async () => {
      const run = await runsRepo.findRunById(runId);
      if (!run) throw new Error("Run not found");
      if (runSessionRegistry.get(runId)) {
        throw new Error("Wait for the run to finish before undoing its changes.");
      }
      const changes = await runsRepo.findTurnChanges(runId, turnId);
      if (!changes) throw new Error("This turn has no recorded changes.");
      if (changes.undoneAt) throw new Error("These changes were already undone.");
      if (changes.truncated) {
        throw new Error(
          "This turn's changes were too large to store in full, so they can't be undone.",
        );
      }
      // Legacy records can contain an unmarked peer shell's edits too.
      const ownershipError = turnUndoOwnershipError(changes.files);
      if (ownershipError) throw new Error(ownershipError);
      const workspace = run.workspaceId
        ? await workspaceService.get(run.workspaceId)
        : null;
      if (!workspace) throw new Error("Workspace not found");

      if (run.isArchived || workspace.isArchived) throw new Error("Restore the run and workspace before undoing changes.");
      return runGitOperation({ workspaceId: workspace.id, operationId: `turn-undo:${runId}:${turnId}`, runId, turnId, changesId: changes.id }, "undo-turn", async (scope) => {
        await scope.bind(workspace.rootPath);
        const result = await scope.step("applied", async () => {
          const targetRoot = await fs.promises.realpath(workspace.rootPath);
          const peerIds = new Set([...runSessionRegistry.active()].map((session) => session.runId));
          for (const id of startingRunResponseIds()) if (id !== runId) peerIds.add(id);
          for (const id of peerIds) {
            const peer = await runsRepo.findRunById(id);
            if (!peer?.workspaceId) continue;
            const peerWorkspace = await workspaceService.get(peer.workspaceId);
            const peerRoot = peerWorkspace ? await fs.promises.realpath(peerWorkspace.rootPath).catch(() => null) : null;
            if (peer.workspaceId === workspace.id || peerRoot === targetRoot) throw new Error("Wait for workspace runs to finish before undoing changes.");
          }
          const { diffText, ...summary } = changes;
          const applies = await gitService.canApplyPatch(workspace.rootPath, diffText, { reverse: true });
          if (!applies) throw new Error("Some of these files changed after this turn, so its changes can't be undone automatically.");
          await gitService.applyPatch(workspace.rootPath, diffText, { reverse: true });
          return { ...summary, undoneAt: new Date() };
        });
        await scope.step("marked", () => runsRepo.markTurnChangesUndone(changes.id, result.undoneAt));

        // The workspace's own diff (sidebar count, Changes tab) moved underneath it.
        await workspaceService
          .resyncDiff(workspace.id)
          .catch((err) =>
            console.error(
              `[RunsService] resyncDiff after undo failed for ${runId}:`,
              err,
            ),
          );
        emit("runs:diffUpdated", {
          runId,
          workspaceId: workspace.id,
          ts: Date.now(),
        });
        return result;
      });
    });
  },

  async deleteRunSession(runId: string): Promise<void> {
    assertOwnedRecord("runs", runId);
    const run = await runsRepo.findRunById(runId);
    if (!run) throw new Error("Run not found");

    const provider = await providersService.getById(run.providerId);
    if (!provider) return;

    const adapter = createWorkAdapter(provider);
    if (adapter.deleteSession) {
      await adapter.deleteSession(runId);
    }
  },
};
