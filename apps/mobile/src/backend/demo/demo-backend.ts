import { CHANNELS } from "@mains/contracts/channels";
import { IDLE_FORK_CAPABILITY } from "@mains/contracts/runs";
import type {
  ArtifactImage,
  ContinueRunPayload,
  FileAttachment,
  ForkRunPayload,
  PendingApproval,
  ReadArtifactImagePayload,
  ReadRunHistoryPayload,
  ReadRunHistoryContentPayload,
  RunHistoryCursor,
  ReadRunTextFilePayload,
  RunTextFile,
  RunSteerPayload,
  RunSteerResponse,
  SkillSummary,
  SpaceModePayload,
  StartRunPayload,
  ToolApprovalResponse,
  UpdateRunSettingsPayload,
} from "@mains/contracts/runs";
import { historyWindow, compareHistoryCursors } from "@mains/contracts/run-history";
import { WS_PROTOCOL_VERSION } from "@mains/contracts/ws-protocol";
import type { ListRunOutputsPayload, ReadRunOutputPayload, ReadRunAttachmentPayload } from "@mains/contracts/run-outputs";
import { demoOutputs, readDemoOutput, demoPromptAttachment, demoAttachmentFile, readDemoAttachment } from "./demo-outputs";
import { conversationSettingsFrom, snapshotRunSettingConfig, type ConversationSettings } from "@mains/contracts/run-settings";

import type { DemoHandler } from "./demo-socket";
import { createDemoReview, DEMO_REVIEW_RUN_ID, readDemoTurnDiff } from "./demo-review";
import rawSnapshot from "./demo-snapshot.json";
import {
  demoScenarioForPrompt,
  type DemoScenario,
  type DemoToolSpec,
} from "./demo-scenarios";

/**
 * The demo Mac: everything a paired Mac answers over the wire, answered from
 * a sanitized snapshot exported by `scripts/export-demo-snapshot.mjs`.
 * Reads serve that snapshot; sends play a small curated local scenario so the
 * reviewer watches the real run UI without an agent or network connection.
 */

/** Rows travel as the wire DTOs with dates as ISO strings; `toDate` reads them. */
type Json = Record<string, unknown>;

interface DemoRun extends Json {
  id: string;
  providerId: string;
  mode: string;
  title: string | null;
  status: string;
  workspaceId: string | null;
  collectionId: string | null;
  createdAt: string;
  updatedAt: string;
}
interface DemoArtifact extends Json {
  id: number;
  runId: string;
  kind: string;
  content: string | null;
  path: string | null;
  metadata: Json | null;
  createdAt: string;
}
interface DemoToolCall extends Json {
  id: number;
  runId: string;
  toolName: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}
interface DemoSnapshot {
  backend: { backendId: string; name: string; appVersion: string };
  account: Json;
  spaces: (Json & { id: string })[];
  collections: Json[];
  projects: Json[];
  providers: (Json & { id: string; config: Json })[];
  models: Record<string, Json[]>;
  skills: Record<string, Json[]>;
  commands: Record<string, Json[]>;
  workspaces: Json[];
  gitStates: Json[];
  diffSummaries: Record<string, Json | null>;
  runs: DemoRun[];
  turns: Record<string, (Json & { id: number })[]>;
  toolCalls: Record<string, (Json & { id: number; runId: string })[]>;
  artifacts: Record<string, DemoArtifact[]>;
  images: Record<string, ArtifactImage>;
}

const snapshot = rawSnapshot as unknown as DemoSnapshot;
const reviewTemplate = snapshot.runs.find((run) => run.providerId === "codex" && run.mode === "developer" &&
  snapshot.workspaces.some((workspace) => workspace.id === run.workspaceId && workspace.name === "mains")) ??
  snapshot.runs.find((run) => run.providerId === "codex" && run.mode === "developer") ?? snapshot.runs[0];

/**
 * Keep the offline Codex demo representative even when its exported snapshot
 * predates plugin discovery. These rows mirror the plugin cards the real
 * backend exposes; matching snapshot skills are replaced instead of duplicated.
 */
const DEMO_CODEX_PLUGINS: SkillSummary[] = [
  {
    name: "documents:documents",
    displayName: "Documents",
    shortDescription: "Create and edit documents",
    scope: "plugin",
    brandColor: "#2563EB",
    userInvokable: true,
  },
  {
    name: "pdf:pdf",
    displayName: "PDF",
    shortDescription: "Read, create, and verify PDFs",
    scope: "plugin",
    brandColor: "#FF002B",
    userInvokable: true,
  },
  {
    name: "spreadsheets:Spreadsheets",
    displayName: "Spreadsheets",
    shortDescription: "Create and edit spreadsheets",
    scope: "plugin",
    brandColor: "#009F57",
    userInvokable: true,
  },
  {
    name: "presentations:Presentations",
    displayName: "Presentations",
    shortDescription: "Create and edit presentations",
    scope: "plugin",
    brandColor: "#F04400",
    userInvokable: true,
  },
  {
    name: "template-creator:template-creator",
    displayName: "Template Creator",
    shortDescription: "Create reusable templates from reference content",
    scope: "plugin",
    brandColor: "#00A98F",
    userInvokable: true,
  },
  {
    name: "codex-app-tools",
    displayName: "codex-app-tools",
    scope: "plugin",
    brandColor: "#4B4B52",
    userInvokable: true,
  },
  {
    name: "sites:sites-building",
    displayName: "Sites",
    shortDescription: "Build and deploy websites",
    scope: "plugin",
    brandColor: "#087DDB",
    userInvokable: true,
  },
  {
    name: "browser:control-in-app-browser",
    displayName: "Browser",
    shortDescription: "Control the in-app browser",
    scope: "plugin",
    brandColor: "#0058A8",
    userInvokable: true,
  },
  {
    name: "unified-computer-use",
    displayName: "unified-computer-use",
    scope: "plugin",
    brandColor: "#4B4B52",
    userInvokable: true,
  },
  {
    name: "chrome:control-chrome",
    displayName: "Chrome",
    shortDescription: "Control Chrome with ChatGPT",
    scope: "plugin",
    brandColor: "#00A98F",
    userInvokable: true,
  },
  {
    name: "computer-use:computer-use",
    displayName: "Computer Use",
    shortDescription: "Control Mac apps from ChatGPT",
    scope: "plugin",
    brandColor: "#071A3A",
    userInvokable: true,
  },
  {
    name: "github",
    displayName: "GitHub",
    shortDescription: "Review pull requests, issues, and checks",
    scope: "plugin",
    brandColor: "#24292F",
    userInvokable: true,
  },
  {
    name: "imagegen",
    displayName: "Image Generation",
    shortDescription: "Create and edit images",
    scope: "plugin",
    brandColor: "#7C3AED",
    userInvokable: true,
  },
  {
    name: "gmail",
    displayName: "Gmail",
    shortDescription: "Read, search, and draft emails",
    scope: "plugin",
    brandColor: "#EA4335",
    userInvokable: true,
  },
  {
    name: "figma",
    displayName: "Figma",
    shortDescription: "Explore and work with Figma designs",
    scope: "plugin",
    brandColor: "#A259FF",
    userInvokable: true,
  },
  {
    name: "expo",
    displayName: "Expo",
    shortDescription: "Build and ship native apps",
    scope: "plugin",
    brandColor: "#4630EB",
    userInvokable: true,
  },
  {
    name: "messages",
    displayName: "Messages",
    shortDescription: "Read and send messages",
    scope: "plugin",
    brandColor: "#34C759",
    userInvokable: true,
  },
  {
    name: "notion",
    displayName: "Notion",
    shortDescription: "Search and update your workspace",
    scope: "plugin",
    brandColor: "#333333",
    userInvokable: true,
  },
  {
    name: "google-calendar",
    displayName: "Google Calendar",
    shortDescription: "View and manage your calendar",
    scope: "plugin",
    brandColor: "#4285F4",
    userInvokable: true,
  },
  {
    name: "asana",
    displayName: "Asana",
    shortDescription: "Plan and manage your work",
    scope: "plugin",
    brandColor: "#F06A6A",
    userInvokable: true,
  },
  {
    name: "linear",
    displayName: "Linear",
    shortDescription: "Track projects and issues",
    scope: "plugin",
    brandColor: "#5E6AD2",
    userInvokable: true,
  },
];

/**
 * The first picker viewport should contain plugins with purpose-built replay
 * scenarios. The remaining rows still work through the generic demo fallback,
 * but come later so a reviewer reaches the strongest examples first.
 */
const DEMO_FEATURED_PLUGIN_ORDER = [
  "imagegen",
  "gmail",
  "google-calendar",
  "figma",
  "github",
  "linear",
  "notion",
  "expo",
  "messages",
  "asana",
] as const;

function demoSkillsForProvider(providerId: string): (Json | SkillSummary)[] {
  const discovered = snapshot.skills[providerId] ?? [];
  if (providerId !== "codex") return discovered;

  const pluginNames = new Set(DEMO_CODEX_PLUGINS.map((plugin) => plugin.name));
  const featuredOrder = new Map<string, number>(
    DEMO_FEATURED_PLUGIN_ORDER.map((name, index) => [name, index]),
  );
  const orderedPlugins = DEMO_CODEX_PLUGINS.map((plugin, sourceIndex) => ({
    plugin,
    sourceIndex,
  }))
    .sort((a, b) => {
      const aFeatured = featuredOrder.get(a.plugin.name);
      const bFeatured = featuredOrder.get(b.plugin.name);
      if (aFeatured !== undefined || bFeatured !== undefined) {
        return (aFeatured ?? Number.MAX_SAFE_INTEGER) -
          (bFeatured ?? Number.MAX_SAFE_INTEGER);
      }
      return a.sourceIndex - b.sourceIndex;
    })
    .map(({ plugin }) => plugin);
  return [
    ...orderedPlugins,
    ...discovered.filter((skill) => !pluginNames.has(String(skill.name))),
  ];
}

/** Between replayed items — slow enough to watch, fast enough for a reviewer. */
const REPLAY_STEP_MS = 700;
/** Demo typing cadence; two word-like tokens per frame keeps the sample legible. */
const STREAM_STEP_MS = 32;
const STREAM_TOKENS_PER_STEP = 2;
/** An ignored approval answers itself, so the demo never wedges. */
const APPROVAL_AUTO_RESOLVE_MS = 15_000;
const RUN_LIST_DEFAULT = 50;

const now = () => new Date().toISOString();

export class DemoBackend implements DemoHandler {
  private readonly review = createDemoReview(reviewTemplate);
  private readonly runs: DemoRun[] = [this.review.run, ...snapshot.runs.map((run) => ({ ...run }))];
  private readonly artifacts = new Map<string, DemoArtifact[]>(
    [...Object.entries(snapshot.artifacts).map(([runId, list]): [string, DemoArtifact[]] => [runId, list.map((a, index) => a.kind === "user-prompt" && index === list.findIndex((item) => item.kind === "user-prompt")
      ? { ...a, metadata: { ...a.metadata, attachments: [...(Array.isArray(a.metadata?.attachments) ? a.metadata.attachments : []), demoPromptAttachment()] } }
      : { ...a })]),
    [DEMO_REVIEW_RUN_ID, this.review.artifacts]],
  );
  private readonly toolCalls = new Map<string, DemoToolCall[]>(
    Object.entries(snapshot.toolCalls).map(([runId, list]) => [
      runId,
      list.map((call) => ({ ...call })) as DemoToolCall[],
    ]),
  );
  private readonly images = new Map<number, ArtifactImage>(
    Object.entries(snapshot.images).map(([artifactId, image]) => [
      Number(artifactId),
      image,
    ]),
  );
  private readonly turns = new Map<string, (Json & { id: number })[]>(
    [...Object.entries(snapshot.turns).map(([runId, list]): [string, (Json & { id: number })[]] => [runId, list.map((t) => ({ ...t }))]),
      [DEMO_REVIEW_RUN_ID, this.review.turns]],
  );
  private readonly spaces = snapshot.spaces.map((space) => ({ ...space }));
  private readonly providers = snapshot.providers.map((provider) => ({
    ...provider,
    config: { ...provider.config },
  }));
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly approvalContinuations = new Map<
    string,
    { runId: string; approve: () => void; deny: () => void }
  >();

  private emit: ((channel: string, payload: unknown) => void) | null = null;
  private readonly timersByRun = new Map<
    string,
    Set<ReturnType<typeof setTimeout>>
  >();
  private nextId = 1_000_000;
  private runCounter = 0;

  attach(emit: (channel: string, payload: unknown) => void): void {
    this.emit = emit;
  }

  detach(): void {
    this.emit = null;
  }

  private push(channel: string, payload: unknown): void {
    this.emit?.(channel, payload);
  }

  private later(runId: string, ms: number, fn: () => void): void {
    const timers = this.timersByRun.get(runId) ?? new Set();
    this.timersByRun.set(runId, timers);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (timers.size === 0) this.timersByRun.delete(runId);
      fn();
    }, ms);
    timers.add(timer);
  }

  private clearTimers(runId: string): void {
    const timers = this.timersByRun.get(runId);
    if (!timers) return;
    for (const timer of timers) clearTimeout(timer);
    this.timersByRun.delete(runId);
  }

  // ── The wire ─────────────────────────────────────────────────────────────

  invoke(channel: string, args: unknown[]): unknown {
    switch (channel) {
      case CHANNELS.runArtifacts.describeAttachmentFile:
      case CHANNELS.runArtifacts.readAttachmentChunk: {
        const request = args[0] as ReadRunAttachmentPayload;
        if (!this.runs.some((run) => run.id === request.runId)) throw new Error("Conversation not found");
        return channel === CHANNELS.runArtifacts.describeAttachmentFile ? demoAttachmentFile(request.runId, request.attachmentId) : readDemoAttachment(request);
      }
      case CHANNELS.runs.listOutputs: {
        const request = args[0] as ListRunOutputsPayload;
        if (!this.runs.some((run) => run.id === request.runId)) throw new Error("Conversation not found");
        return { items: request.offset ? [] : demoOutputs(request.runId).filter((item) => request.artifactId === undefined || item.artifactId === request.artifactId), nextOffset: null };
      }
      case CHANNELS.runs.readOutputFile: {
        const request = args[0] as ReadRunOutputPayload;
        if (!this.runs.some((run) => run.id === request.runId)) throw new Error("Conversation not found");
        return readDemoOutput(request);
      }
      case CHANNELS.backend.describe:
        return {
          backendId: snapshot.backend.backendId,
          name: snapshot.backend.name,
          appVersion: snapshot.backend.appVersion,
          protocolVersion: WS_PROTOCOL_VERSION,
          capabilities: ["runs", "workspace", "providers", "space", "projects", "collections", IDLE_FORK_CAPABILITY],
          serverTime: now(),
        };
      case CHANNELS.account.get:
        return snapshot.account;
      case CHANNELS.space.getAll:
        return this.spaces;
      case CHANNELS.collections.list:
        return snapshot.collections;
      case CHANNELS.projects.list:
        return snapshot.projects;
      case CHANNELS.providers.getEnabled:
        return this.providers;
      case CHANNELS.providers.getModels:
        return snapshot.models[String(args[0])] ?? [];
      case CHANNELS.providers.getSkills:
        return demoSkillsForProvider(String(args[0]));
      case CHANNELS.providers.getCommands:
        return snapshot.commands[String(args[0])] ?? [];
      case CHANNELS.providers.updateRunSettings:
        return this.updateRunSettings(String(args[0]), (args[1] ?? {}) as UpdateRunSettingsPayload);
      case CHANNELS.workspace.list:
        return snapshot.workspaces;
      case CHANNELS.workspace.listGitStates:
        return snapshot.gitStates;
      case CHANNELS.workspace.getLatestDiffSummary:
        return snapshot.diffSummaries[String(args[0])] ?? null;
      case CHANNELS.runs.getAll: {
        const limit = typeof args[0] === "number" ? args[0] : RUN_LIST_DEFAULT;
        return [...this.runs]
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, limit);
      }
      case CHANNELS.runs.getById:
        return this.runs.find((run) => run.id === args[0]) ?? null;
      case CHANNELS.runs.updateConversationSettings:
        return this.updateConversationSettings(String(args[0]), args[1] as ConversationSettings);
      case CHANNELS.runs.listPendingApprovals: {
        const runId = typeof args[0] === "string" ? args[0] : null;
        return [...this.approvals.values()].filter(
          (approval) => !runId || approval.runId === runId,
        );
      }
      case CHANNELS.runs.readHistoryContent: {
        const request = args[0] as ReadRunHistoryContentPayload;
        if (request.source === "turn-diff") return readDemoTurnDiff(request.runId, request.id, request.offset);
        const artifact = this.artifacts.get(request.runId)?.find((row) => row.id === request.id);
        const call = this.toolCalls.get(request.runId)?.find((row) => row.id === request.id);
        if (request.source === "artifact" ? !artifact : !call) throw new Error("Content not found in this conversation");
        const text = request.source === "artifact" ? String(artifact?.content ?? "")
          : JSON.stringify((request.source === "tool-input" ? call?.input : call?.output) ?? null);
        const characters = Array.from(text);
        const offset = request.offset ?? 0;
        return { text: characters.slice(offset, offset + 8192).join(""), offset,
          nextOffset: offset + 8192 < characters.length ? offset + 8192 : null, totalChars: characters.length };
      }
      case CHANNELS.runs.getHistory: {
        const request = args[0] as ReadRunHistoryPayload;
        const artifacts = this.artifacts.get(request.runId) ?? [];
        const calls = this.toolCalls.get(request.runId) ?? [];
        const artifactKey = (artifact: DemoArtifact): RunHistoryCursor => ({
          timestamp: artifact.metadata?.voice === true && typeof artifact.metadata.voiceStartedAt === "number"
            ? artifact.metadata.voiceStartedAt : new Date(artifact.createdAt).getTime(),
          source: "artifact", id: artifact.id,
        });
        const toolKey = (call: DemoToolCall): RunHistoryCursor => ({ timestamp: new Date(String(call.createdAt)).getTime(), source: "tool", id: call.id });
        const keys = [...artifacts.map(artifactKey), ...calls.map(toolKey)].sort(compareHistoryCursors);
        const anchors = artifacts.filter((a) => a.kind === "user-prompt").map(artifactKey).sort(compareHistoryCursors);
        if (!anchors.length) anchors.push(...keys.filter((_, index) => index % 20 === 0));
        else if (keys[0] && compareHistoryCursors(keys[0], anchors[0]) < 0) anchors.unshift(keys[0]);
        const range = historyWindow(anchors, request);
        const contains = (key: RunHistoryCursor) => range.start && compareHistoryCursors(key, range.start) >= 0 && (!range.end || compareHistoryCursors(key, range.end) < 0);
        const turns = this.turns.get(request.runId) ?? [];
        const turnTime = (turn: Json) => new Date(String(turn.startedAt ?? turn.createdAt)).getTime();
        const preceding = [...turns].reverse().find((t) => range.start && turnTime(t) <= range.start.timestamp);
        return {
          artifacts: artifacts.filter((a) => contains(artifactKey(a))),
          toolCalls: calls.filter((c) => contains(toolKey(c))),
          turns: turns.filter((t) => range.start && (turnTime(t) >= range.start.timestamp || t.id === preceding?.id) && (!range.end || turnTime(t) <= range.end.timestamp)),
          ...range, last: keys.at(-1) ?? null,
          hasOlder: Boolean(keys[0] && range.start && compareHistoryCursors(keys[0], range.start) < 0),
          hasNewer: Boolean(keys.at(-1) && range.end && compareHistoryCursors(keys.at(-1)!, range.end) >= 0),
        };
      }
      case CHANNELS.runTurns.getByRun:
        return this.turns.get(String(args[0])) ?? [];
      case CHANNELS.runToolCalls.getByRun:
        return this.toolCalls.get(String(args[0])) ?? [];
      case CHANNELS.runArtifacts.getByRun: {
        const list = this.artifacts.get(String(args[0])) ?? [];
        const sinceId = typeof args[1] === "number" ? args[1] : null;
        return sinceId === null ? list : list.filter((artifact) => artifact.id > sinceId);
      }
      case CHANNELS.runArtifacts.readImage: {
        const { artifactId } = args[0] as ReadArtifactImagePayload;
        const image = this.images.get(artifactId);
        if (!image) throw new Error("Image file is missing");
        return image;
      }
      case CHANNELS.runs.readTextFile: {
        const { filePath } = args[0] as ReadRunTextFilePayload;
        const fileName = filePath.split("/").pop() || "document.md";
        return {
          fileName,
          relativePath: fileName,
          content: `# ${fileName}\n\nMarkdown documents open here when the demo Mac is active.`,
        } satisfies RunTextFile;
      }
      case CHANNELS.runs.execute:
        return this.execute(args[0] as StartRunPayload);
      case CHANNELS.runs.continue:
        return this.continueRun(args[0] as ContinueRunPayload);
      case CHANNELS.runs.steer:
        return this.steer(args[0] as RunSteerPayload);
      case CHANNELS.runs.fork:
        return this.fork(args[0] as ForkRunPayload);
      case CHANNELS.runs.abort:
        return this.abort(String(args[0]));
      case CHANNELS.runs.toolApprovalResponse:
        return this.respondToApproval(args[0] as ToolApprovalResponse);
      case CHANNELS.space.update:
        return this.updateSpace(String(args[0]), (args[1] ?? {}) as Partial<SpaceModePayload>);
      default:
        throw new Error(`The demo Mac does not answer "${channel}"`);
    }
  }

  // ── Settings ─────────────────────────────────────────────────────────────

  private updateConversationSettings(runId: string, settings: ConversationSettings): ConversationSettings {
    const run = this.runs.find((row) => row.id === runId);
    if (!run) throw new Error("Run not found");
    const valid = conversationSettingsFrom({ conversationSettings: settings });
    if (!valid) throw new Error("Invalid conversation settings");
    run.configSnapshot = { ...(run.configSnapshot as Json ?? {}), conversationSettings: valid };
    this.push(CHANNELS.runs.updated, { runId, ts: Date.now() });
    return valid;
  }

  private updateSpace(spaceId: string, patch: Partial<SpaceModePayload>): Json {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) throw new Error("Space not found");
    if (patch.mode) space.mode = patch.mode;
    return space;
  }

  /** The same key-per-provider mapping the desktop applies (`lib/models.ts` reads it back). */
  private updateRunSettings(providerId: string, patch: UpdateRunSettingsPayload): Json {
    const provider = this.providers.find((p) => p.id === providerId);
    if (!provider) throw new Error("Provider not found");
    const config = provider.config;
    const effortCoupled = providerId === "codex" || providerId === "cursor";
    if (patch.effortLevel !== undefined) {
      if (effortCoupled) config.modelReasoningEffort = patch.effortLevel;
      else if (patch.effortLevel === "ultracode") config.ultracode = true;
      else {
        config.ultracode = false;
        config.effortLevel = patch.effortLevel;
        config.thinkingMode = patch.effortLevel !== "";
      }
    }
    if (patch.permissionMode !== undefined) {
      const key = { claude_code: "permissionMode", copilot_cli: "permissionMode", codex: "sandboxMode", cursor: "mode", opencode: "agent" }[
        providerId
      ];
      if (key) config[key] = patch.permissionMode;
    }
    if (patch.fastMode !== undefined) {
      if (providerId === "codex") config.serviceTier = patch.fastMode ? "fast" : "standard";
      else config.fastMode = patch.fastMode;
    }
    if (patch.goalMode !== undefined) config.goalMode = patch.goalMode;
    if (patch.planMode !== undefined) config.planMode = patch.planMode;
    return provider;
  }

  // ── Runs: every send plays a bundled, prompt-matched scenario ────────────

  private execute(payload: StartRunPayload): { runId: string } {
    this.runCounter += 1;
    const runId = `demo-run-${Date.now()}-${this.runCounter}`;
    const space = this.spaces.find((s) => s.id === payload.spaceId);
    const settings = payload.conversationSettings ?? {
      model: payload.model ?? "",
      config: snapshotRunSettingConfig(payload.providerId, this.providers.find((p) => p.id === payload.providerId)?.config),
    };
    const run: DemoRun = {
      id: runId,
      accountId: "demo-account",
      workspaceId: payload.workspaceId ?? null,
      collectionId: payload.collectionId ?? null,
      spaceId: payload.spaceId,
      providerId: payload.providerId,
      mode: (space?.mode as string | undefined) ?? "chat",
      model: settings.model || null,
      configSnapshot: { ...settings.config, conversationSettings: settings },
      title: null,
      goal: payload.goal,
      status: "running",
      startedAt: now(),
      endedAt: null,
      lastError: null,
      stopReason: null,
      isArchived: false,
      createdAt: now(),
      updatedAt: now(),
    };
    this.runs.push(run);
    this.artifacts.set(runId, []);
    this.toolCalls.set(runId, []);
    this.turns.set(runId, []);
    this.startReplay(
      run,
      payload.goal,
      payload.attachments,
      payload.contextSkills,
    );
    return { runId };
  }

  private continueRun(payload: ContinueRunPayload): { runId: string; resumed: boolean } {
    const run = this.runs.find((r) => r.id === payload.runId);
    if (!run) throw new Error("Run not found");
    run.status = "running";
    run.endedAt = null;
    run.updatedAt = now();
    const previous = (run.configSnapshot as Json | undefined) ?? {};
    const settings = payload.conversationSettings ?? conversationSettingsFrom(previous);
    if (settings) run.configSnapshot = { ...previous, ...settings.config, conversationSettings: conversationSettingsFrom(previous) ?? settings };
    this.startReplay(
      run,
      payload.message,
      payload.attachments,
      payload.contextSkills,
    );
    return { runId: run.id, resumed: true };
  }

  /** A message for the replay in flight, recorded as the Mac records a steer; the scenario plays on. */
  private steer(payload: RunSteerPayload): RunSteerResponse {
    const run = this.runs.find((r) => r.id === payload.runId);
    if (!run) throw new Error("Run not found");
    if (run.status !== "running") throw new Error("There is no active turn to steer. The message stays queued.");
    this.appendArtifact(run, "user-prompt", payload.message, {
      source: "user",
      delivery: "steer",
      clientUserMessageId: payload.clientUserMessageId,
    });
    return { runId: run.id, turnId: `demo-steer-${payload.clientUserMessageId}` };
  }

  private fork(payload: ForkRunPayload): { runId: string; sourceRunId: string } {
    const source = this.runs.find((run) => run.id === payload.sourceRunId);
    if (!source || source.accountId !== payload.accountId || source.isArchived || source.isReplica ||
        source.status === "running" || source.status === "queued") throw new Error("Fork a finished local conversation.");
    const runId = `demo-run-${Date.now()}-${++this.runCounter}`;
    const turns = new Map((this.turns.get(source.id) ?? []).filter((turn) => turn.status === "completed")
      .map((turn) => [turn.id, (turn.metadata as Json | null)?.providerTurnId]));
    const messages = (this.artifacts.get(source.id) ?? []).filter((row) => row.kind === "user-prompt" ||
      row.kind === "report" && !row.metadata?.isFromSubagent).map((row) => ({
      ...row, id: this.nextId++, runId,
      metadata: { forkHistory: true, source: row.metadata?.source, attachments: row.metadata?.attachments,
        forkTurnId: row.metadata?.forkTurnId ?? turns.get(Number(row.metadata?.turnId)) },
    }));
    let end = messages.length;
    if (payload.lastTurnId !== undefined) {
      end = messages.findLastIndex((row) => row.kind === "report" && row.metadata.forkTurnId === payload.lastTurnId) + 1;
      if (!end) throw new Error("Unknown reply");
    }
    this.runs.push({ ...source, id: runId, title: `Fork of ${source.title ?? "chat"}`, goal: null, status: "succeeded",
      startedAt: null, endedAt: null, pinnedAt: null, lastError: null, createdAt: now(), updatedAt: now() });
    this.artifacts.set(runId, messages.slice(0, end));
    this.toolCalls.set(runId, []);
    this.turns.set(runId, []);
    this.push(CHANNELS.runs.updated, { runId, ts: Date.now() });
    return { runId, sourceRunId: payload.sourceRunId };
  }

  private abort(runId: string): void {
    const run = this.runs.find((r) => r.id === runId);
    if (!run) return;
    this.clearTimers(runId);
    for (const approval of this.approvals.values()) {
      if (approval.runId !== runId) continue;
      this.approvals.delete(approval.requestId);
      this.approvalContinuations.delete(approval.requestId);
      this.push(CHANNELS.runs.toolApprovalResolved, {
        requestId: approval.requestId,
      });
    }
    run.status = "canceled";
    const active = this.turns.get(runId)?.at(-1);
    if (active?.status === "active") Object.assign(active, { status: "completed", endedAt: now() });
    run.endedAt = now();
    run.updatedAt = now();
    this.push(CHANNELS.runs.statusChanged, { runId, status: "canceled", ts: Date.now() });
  }

  private respondToApproval(response: ToolApprovalResponse): void {
    const approval = this.approvals.get(response.requestId);
    const continuation = this.approvalContinuations.get(response.requestId);
    if (!approval || !continuation) return;
    this.approvals.delete(response.requestId);
    this.approvalContinuations.delete(response.requestId);
    this.push(CHANNELS.runs.toolApprovalResolved, { requestId: response.requestId });
    if (response.approved) continuation.approve();
    else continuation.deny();
  }

  /**
   * Play a curated scenario onto `run`. The reviewer's own prompt is always
   * the subject, and the transcript explicitly says that bundled sample data
   * is being used. Agent text takes the ephemeral stream path before its real
   * `eventPersisted` push, so the phone exercises both halves of a paired run.
   */
  private startReplay(
    run: DemoRun,
    prompt: string,
    attachments?: FileAttachment[],
    contextSkills?: SkillSummary[],
  ): void {
    const scenario = demoScenarioForPrompt(prompt, contextSkills);
    const turns = this.turns.get(run.id) ?? [];
    turns.push({ id: this.nextId++, runId: run.id, turnIndex: turns.length, status: "active", model: run.model,
      startedAt: now(), createdAt: now(), endedAt: null });
    this.turns.set(run.id, turns);
    this.push(CHANNELS.runs.statusChanged, { runId: run.id, status: "running", ts: Date.now() });

    const files = (attachments ?? []).map((attachment) => ({
      path: `/Users/demo/Shared from iPhone/${safeFileName(attachment.name)}`,
    }));
    this.appendArtifact(run, "user-prompt", prompt, {
      source: "user",
      ...(contextSkills?.length ? { skills: contextSkills } : {}),
      ...(files.length ? { files } : {}),
    });

    this.later(run.id, REPLAY_STEP_MS, () => {
      if (run.status !== "running") return;
      if (!run.title) {
        run.title = scenario.title;
        run.updatedAt = now();
        this.push(CHANNELS.runs.updated, { runId: run.id, ts: Date.now() });
      }
      this.streamReport(run, scenario.intro(prompt), () => {
        this.playInspection(run, scenario, prompt, 0);
      });
    });
  }

  private playInspection(
    run: DemoRun,
    scenario: DemoScenario,
    prompt: string,
    index: number,
  ): void {
    this.later(run.id, REPLAY_STEP_MS, () => {
      if (run.status !== "running") return;
      const tool = scenario.inspectionTools[index];
      if (!tool) {
        if (scenario.resultImage) {
          this.appendImageArtifact(run, scenario.resultImage);
        }
        if (!scenario.approval) {
          this.finishAfterReport(run, scenario.approvedResult(prompt));
          return;
        }
        this.askApproval(run, scenario, prompt);
        return;
      }
      this.appendToolCall(run, tool);
      this.playInspection(run, scenario, prompt, index + 1);
    });
  }

  /** One approval per scenario, with genuinely different approve/deny branches. */
  private askApproval(
    run: DemoRun,
    scenario: DemoScenario,
    prompt: string,
  ): void {
    const approvalSpec = scenario.approval;
    if (!approvalSpec) {
      this.finishAfterReport(run, scenario.approvedResult(prompt));
      return;
    }
    const requestId = `demo-approval-${Date.now()}-${this.nextId++}`;
    const approval: PendingApproval = {
      requestId,
      runId: run.id,
      toolName: "Bash",
      toolInput: { command: approvalSpec.command },
      kind: "tool_approval",
      header: approvalSpec.header,
      question: approvalSpec.question,
      timestamp: Date.now(),
      expiresAt: Date.now() + APPROVAL_AUTO_RESOLVE_MS,
    };
    this.approvals.set(requestId, approval);
    this.approvalContinuations.set(requestId, {
      runId: run.id,
      approve: () => {
        if (run.status !== "running") return;
        this.appendToolCall(run, {
          toolName: "Bash",
          input: {
            command: approvalSpec.command,
            description: "Validate the sample mobile workspace",
          },
          output: approvalSpec.output,
        });
        this.finishAfterReport(run, scenario.approvedResult(prompt));
      },
      deny: () => {
        if (run.status !== "running") return;
        this.finishAfterReport(
          run,
          scenario.deniedResult?.(prompt) ??
            "The demo action was skipped because approval was declined.",
        );
      },
    });
    this.push(CHANNELS.runs.toolApprovalRequest, approval);
    this.later(run.id, APPROVAL_AUTO_RESOLVE_MS, () => {
      if (!this.approvals.has(requestId)) return;
      this.respondToApproval({ requestId, approved: true });
    });
  }

  private appendArtifact(
    run: DemoRun,
    kind: string,
    content: string,
    metadata: Json = { source: "assistant.message", isFromSubagent: false },
  ): void {
    const list = this.artifacts.get(run.id) ?? [];
    this.artifacts.set(run.id, list);
    list.push({
      id: this.nextId++,
      runId: run.id,
      kind,
      content,
      path: null,
      metadata: { ...metadata, turnId: this.turns.get(run.id)?.at(-1)?.id },
      createdAt: now(),
    });
    run.updatedAt = now();
    this.push(CHANNELS.runs.eventPersisted, { runId: run.id, ts: Date.now() });
  }

  /** Exercise the same transient WebSocket path as a paired Mac before persisting. */
  private streamReport(run: DemoRun, content: string, onComplete: () => void): void {
    const tokens = content.match(/\S+\s*/g) ?? [content];
    const streamId = `demo-msg-${run.id}-${this.nextId++}`;
    let count = 0;
    const step = () => {
      if (run.status !== "running") return;
      count = Math.min(tokens.length, count + STREAM_TOKENS_PER_STEP);
      this.push(CHANNELS.runs.ephemeralEvent, {
        runId: run.id,
        event: {
          type: "artifact",
          kind: "report",
          content: tokens.slice(0, count).join(""),
          metadata: { source: "agent_message_streaming" },
          streamId,
        },
        ts: Date.now(),
      });
      if (count < tokens.length) {
        this.later(run.id, STREAM_STEP_MS, step);
        return;
      }
      this.appendArtifact(run, "report", content);
      onComplete();
    };
    step();
  }

  private appendToolCall(run: DemoRun, tool: DemoToolSpec): void {
    const calls = this.toolCalls.get(run.id) ?? [];
    this.toolCalls.set(run.id, calls);
    const timestamp = now();
    calls.push({
      id: this.nextId++,
      runId: run.id,
      toolName: tool.toolName,
      status: "done",
      input: tool.input,
      output: tool.output,
      error: null,
      startedAt: timestamp,
      endedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    run.updatedAt = timestamp;
    this.push(CHANNELS.runs.eventPersisted, { runId: run.id, ts: Date.now() });
  }

  private appendImageArtifact(
    run: DemoRun,
    imageSpec: NonNullable<DemoScenario["resultImage"]>,
  ): void {
    const image = this.images.get(imageSpec.sourceArtifactId);
    if (!image) return;

    const artifactId = this.nextId++;
    this.images.set(artifactId, image);
    const list = this.artifacts.get(run.id) ?? [];
    this.artifacts.set(run.id, list);
    list.push({
      id: artifactId,
      runId: run.id,
      kind: "image",
      content: "",
      path: null,
      metadata: {
        kind: "image",
        fileName: imageSpec.fileName,
        source: "bundled-demo",
      },
      createdAt: now(),
    });
    run.updatedAt = now();
    this.push(CHANNELS.runs.eventPersisted, { runId: run.id, ts: Date.now() });
  }

  private finishAfterReport(run: DemoRun, report: string): void {
    this.later(run.id, REPLAY_STEP_MS, () => {
      if (run.status !== "running") return;
      this.streamReport(run, report, () => {
        this.later(run.id, REPLAY_STEP_MS, () => this.finishRun(run));
      });
    });
  }

  private finishRun(run: DemoRun): void {
    if (run.status !== "running") return;
    const turn = this.turns.get(run.id)?.at(-1);
    if (turn?.status === "active") Object.assign(turn, { status: "completed", endedAt: now(),
      metadata: { providerTurnId: `demo-turn-${turn.id}` } });
    run.status = "succeeded";
    run.endedAt = now();
    run.updatedAt = now();
    this.clearTimers(run.id);
    this.push(CHANNELS.runs.statusChanged, {
      runId: run.id,
      status: "succeeded",
      ts: Date.now(),
    });
  }
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/\0]/g, "-").trim();
  return cleaned || "attachment";
}
