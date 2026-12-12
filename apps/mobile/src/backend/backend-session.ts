import { createDecisionOwner } from "@mains/contracts/decision-owner";
import * as Network from "expo-network";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { toWebSocketUrl } from "@mains/contracts/backend";
import { IDLE_FORK_CAPABILITY } from "@mains/contracts/runs";
import { setHistoryFollowing } from "./run-history";
import { CHANNELS } from "@mains/contracts/channels";
import type { ListRunOutputsPayload, ReadRunOutputPayload, ReadRunAttachmentPayload, RunAttachmentFile, RunOutputsPage, RunOutputChunk } from "@mains/contracts/run-outputs";
import { rememberOutputs, rememberAttachment, cachedAttachment, clearOutputCache } from "./output-cache";
import { AttachmentFileReader, type AttachmentFileHint } from "./attachment-files";
import { parsePromptDocuments } from "@/lib/prompt-documents";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import type {
  AccountResponse,
  ContinueRunPayload,
  ContinueRunResponse,
  FileAttachment,
  ForkRunPayload,
  ForkRunResponse,
  ModeId,
  SkillSummary,
  SpaceModePayload,
  StartRunPayload,
  StartRunResponse,
  ToolApprovalResponse,
  ArtifactImage,
  RunTextFile,
  RunEphemeralEvent,
  ReadRunHistoryContentPayload,
  RunHistoryContentPage,
  RunSteerPayload,
  RunSteerResponse,
} from "@mains/contracts/runs";
import type {
  AnswerAsyncQuestionsPayload,
  AnswerAsyncQuestionsResponse,
  DismissAsyncQuestionsPayload,
} from "@mains/contracts/async-questions";
import { db } from "@/db/client";
import { runArtifacts, runs, spaces } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import type { ServiceResponse } from "@mains/contracts/ws-protocol";
import {
  hasAiDataConsent,
  missingAiDataConsentMessage,
} from "@/lib/ai-data-consent";
import { newCommandId } from "@/lib/ids";

import {
  ConnectionSupervisor,
  type ConnectionState,
  type SupervisorSignals,
} from "./connection-supervisor";
import {
  forgetPairedBackend,
  loadPairedBackend,
  type PairedBackend,
} from "./paired-backend-store";
import {
  attachRunEvents,
  attachTargetEvents,
  clearBackend,
  deletePendingApproval,
  describeBackend,
  firstSpaceId,
  getLastSpaceId,
  setLastSpaceId,
  syncContextSources,
  type ContextSourcesResult,
  syncRun,
  syncSnapshot,
  syncTargets,
  upsertBackend,
  readArtifactImage,
  readAttachmentImage,
  readRunTextFile,
  readHistoryContent,
  applyConversationSettings,
} from "./sync";
import { WsTransport, type CloseInfo } from "./ws-transport";
import { deliverCommand } from "./command-delivery";
import {
  clearAllStreamingMessages,
  clearStreamingMessages,
  receiveStreamingMessage,
} from "./streaming-messages";
import {
  createDemoTransport,
  DEMO_BACKEND_ID,
  isDemoEndpoint,
} from "./demo/transport";

/**
 * The app-wide composition of paired backend + supervisor + sync: one instance
 * for the app's lifetime, started from the root layout. Screens observe it
 * with `useSession()` and read data from the projection tables, never from
 * the socket. Later a second backend (another Mac, a cloud executor) becomes a
 * second supervisor in here; the screens won't notice.
 */

export interface SessionSnapshot {
  /** False until the keychain has been read once. */
  loaded: boolean;
  backend: PairedBackend | null;
  connection: ConnectionState;
  /** The Mac's account id — run mutations must carry it. Known once connected. */
  accountId: string | null;
  /** The space new runs are aimed at; chosen in the sidebar, remembered per Mac. */
  selectedSpaceId: string | null;
  /** When the projection last finished a full pull from the Mac; null before the first. */
  lastSyncedAt: Date | null;
  /** True while a "sync now" is out — the one pull the user asked for by hand. */
  refreshing: boolean;
}

const IDLE: ConnectionState = { kind: "idle" };

function isAuthRefusal(info: CloseInfo): boolean {
  return /\b401\b|unauthorized/i.test(info.reason ?? "");
}

function platformSignals(): SupervisorSignals {
  return {
    network: {
      async isOnline() {
        const state = await Network.getNetworkStateAsync();
        return state.isConnected ?? true;
      },
      subscribe(listener) {
        const subscription = Network.addNetworkStateListener((state) => {
          listener(state.isConnected ?? true);
        });
        return () => subscription.remove();
      },
    },
    lifecycle: {
      isActive() {
        return AppState.currentState === "active";
      },
      subscribe(listener) {
        const subscription = AppState.addEventListener("change", (state) => {
          listener(state === "active");
        });
        return () => subscription.remove();
      },
    },
  };
}

/** Demo Mode is fully on-device and must also work without a network. */
function demoSignals(): SupervisorSignals {
  const signals = platformSignals();
  return {
    ...signals,
    network: {
      async isOnline() {
        return true;
      },
      subscribe() {
        return () => {};
      },
    },
  };
}

class BackendSession {
  private snapshot: SessionSnapshot = {
    loaded: false,
    backend: null,
    connection: IDLE,
    accountId: null,
    selectedSpaceId: null,
    lastSyncedAt: null,
    refreshing: false,
  };
  private readonly listeners = new Set<() => void>();
  private readonly contextSourceListeners = new Set<(providerId: string) => void>();

  private supervisor: ConnectionSupervisor | null = null;
  private unsubscribeSupervisor: (() => void) | null = null;
  private transport: WsTransport | null = null;
  private readonly attachmentFiles = new AttachmentFileReader();
  private detachEvents: (() => void) | null = null;
  private viewingRunId: string | null = null;

  getSnapshot = (): SessionSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** (Re)read the paired backend from the keychain and connect to it. */
  async start(): Promise<void> {
    this.stop();
    const backend = await loadPairedBackend();
    if (!backend) {
      this.publish({
        loaded: true,
        backend: null,
        connection: IDLE,
        accountId: null,
        selectedSpaceId: null,
        lastSyncedAt: null,
        refreshing: false,
      });
      return;
    }
    upsertBackend({
      backendId: backend.backendId,
      name: backend.name,
      appVersion: backend.appVersion,
      protocolVersion: backend.protocolVersion,
      capabilities: [],
      serverTime: backend.pairedAt,
    });
    this.publish({
      loaded: true,
      backend,
      connection: { kind: "connecting", endpoint: backend.endpoints[0] ?? "" },
      accountId: null,
      selectedSpaceId: getLastSpaceId(backend.backendId) ?? firstSpaceId(backend.backendId),
      lastSyncedAt: null,
      refreshing: false,
    });

    const supervisor = new ConnectionSupervisor({
      endpoints: backend.endpoints,
      createTransport: (endpoint) => {
        // The demo Mac lives inside the app; its endpoint only picks the socket.
        const transport = isDemoEndpoint(endpoint)
          ? createDemoTransport()
          : new WsTransport(toWebSocketUrl(endpoint), {
              token: backend.deviceToken,
              isFatalClose: isAuthRefusal,
            });
        this.transport = transport;
        return transport;
      },
      onConnected: async (transport) => {
        const descriptor = await describeBackend(transport);
        upsertBackend(descriptor);
        const account = await transport.invoke(CHANNELS.account.get);
        if (account.success && account.data) {
          this.publish({ ...this.snapshot, accountId: (account.data as AccountResponse).id });
        }
        await syncSnapshot(transport, backend.backendId);
        this.publish({ ...this.snapshot, lastSyncedAt: new Date() });
        this.ensureSelectedSpace(backend.backendId);
        this.detachEvents?.();
        const detachRuns = attachRunEvents(transport, backend.backendId, {
          isViewing: (runId) => runId === this.viewingRunId,
        });
        const detachStreaming = transport.subscribe(CHANNELS.runs.ephemeralEvent, (payload) => {
          const event = payload as RunEphemeralEvent;
          if (this.transport === transport && this.snapshot.backend?.backendId === backend.backendId && event.runId === this.viewingRunId) receiveStreamingMessage(event);
        });
        const detachTargets = attachTargetEvents(transport, backend.backendId);
        const detachSkills = transport.subscribe(CHANNELS.providers.skillsUpdated, (payload) => {
          if (this.transport !== transport || this.snapshot.backend?.backendId !== backend.backendId) return;
          const providerId = (payload as { providerId?: unknown })?.providerId;
          if (typeof providerId === "string") for (const listener of this.contextSourceListeners) listener(providerId);
        });
        this.detachEvents = () => {
          detachRuns();
          detachStreaming();
          detachTargets();
          detachSkills();
        };
        if (this.viewingRunId) {
          void syncRun(transport, backend.backendId, this.viewingRunId).catch(() => {});
        }
        return descriptor;
      },
      signals: backend.backendId === DEMO_BACKEND_ID ? demoSignals() : platformSignals(),
    });
    this.supervisor = supervisor;
    this.unsubscribeSupervisor = supervisor.subscribe(() => {
      this.publish({ ...this.snapshot, connection: supervisor.getState() });
    });
    await supervisor.start();
  }

  stop(): void {
    clearAllStreamingMessages();
    this.detachEvents?.();
    this.detachEvents = null;
    this.unsubscribeSupervisor?.();
    this.unsubscribeSupervisor = null;
    this.supervisor?.dispose();
    this.supervisor = null;
    this.transport = null;
    if (this.snapshot.connection !== IDLE) {
      this.publish({ ...this.snapshot, connection: IDLE });
    }
  }

  /** Forget the Mac: credentials, projection, connection. */
  async forget(): Promise<void> {
    const backendId = this.snapshot.backend?.backendId;
    this.stop();
    this.attachmentFiles.clear();
    await forgetPairedBackend();
    if (backendId) clearOutputCache(backendId);
    if (backendId) clearBackend(backendId);
    this.publish({
      loaded: true,
      backend: null,
      connection: IDLE,
      accountId: null,
      selectedSpaceId: null,
      lastSyncedAt: null,
      refreshing: false,
    });
  }

  // ── Run target (space) ──

  /** Keep the selection pointing at a space that still exists; fall back to the first. */
  private ensureSelectedSpace(backendId: string): void {
    const current = this.snapshot.selectedSpaceId;
    const exists = current
      ? db
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.backendId, backendId), eq(spaces.id, current)))
          .get() !== undefined
      : false;
    if (exists) return;
    const fallback = firstSpaceId(backendId);
    if (fallback) {
      setLastSpaceId(backendId, fallback);
    }
    this.publish({ ...this.snapshot, selectedSpaceId: fallback });
  }

  /** The sidebar's space switcher. */
  selectSpace(spaceId: string): void {
    const backendId = this.snapshot.backend?.backendId;
    if (backendId) setLastSpaceId(backendId, spaceId);
    this.publish({ ...this.snapshot, selectedSpaceId: spaceId });
  }

  /**
   * The mode segment: like the desktop's mode picker, it edits the space
   * itself (provider/mode compatibility is checked on the Mac).
   */
  async setSpaceMode(spaceId: string, mode: ModeId): Promise<ServiceResponse<unknown>> {
    const payload: SpaceModePayload = { mode };
    const result = await this.command(CHANNELS.space.update, [spaceId, payload]);
    const backendId = this.snapshot.backend?.backendId;
    if (result.success && this.transport && backendId) {
      await syncTargets(this.transport, backendId).catch(() => {});
    }
    return result;
  }

  /** Save only this conversation's next-message preferences. */
  async updateConversationSettings(
    backendId: string,
    runId: string,
    settings: ConversationSettings,
  ): Promise<ServiceResponse<ConversationSettings>> {
    if (this.snapshot.backend?.backendId !== backendId) {
      return { success: false, error: "The connected computer changed" };
    }
    const result = await this.command<ConversationSettings>(
      CHANNELS.runs.updateConversationSettings, [runId, settings], { backendId },
    );
    if (this.snapshot.backend?.backendId !== backendId) {
      return { success: false, error: "The connected computer changed" };
    }
    if (result.success) {
      applyConversationSettings(backendId, runId, result.data);
      // Join the serialized pull before dropping the sheet's pending selection.
      if (this.transport) await syncRun(this.transport, backendId, runId).catch(() => {});
    }
    return result;
  }

  /** Start a run in the selected space. Resolves the new run id. */
  async startRun(input: {
    goal: string;
    workspaceId?: string | null;
    collectionId?: string | null;
    /** Skills the composer attached; the Mac injects them and chips the prompt. */
    contextSkills?: SkillSummary[];
    /** Phone-local files serialized for the Mac's attachment pipeline. */
    attachments?: FileAttachment[];
    /** The exact model/config shown in this conversation's composer. */
    conversationSettings: ConversationSettings;
  }): Promise<ServiceResponse<StartRunResponse>> {
    const { accountId, backend, selectedSpaceId } = this.snapshot;
    if (!accountId || !backend) {
      return { success: false, error: "Not connected to Mains on your computer yet" };
    }
    if (!selectedSpaceId) {
      return { success: false, error: "Pick a space in the sidebar first" };
    }
    const space = db
      .select()
      .from(spaces)
      .where(and(eq(spaces.backendId, backend.backendId), eq(spaces.id, selectedSpaceId)))
      .get();
    if (!space) {
      return { success: false, error: "That space no longer exists in Mains on your computer" };
    }
    if (
      backend.backendId !== DEMO_BACKEND_ID &&
      !hasAiDataConsent(backend.backendId, space.providerId)
    ) {
      return {
        success: false,
        error: missingAiDataConsentMessage(space.providerId),
      };
    }
    const model = input.conversationSettings.model;
    const payload: StartRunPayload = {
      accountId,
      spaceId: space.id,
      providerId: space.providerId,
      goal: input.goal,
      conversationSettings: input.conversationSettings,
      // Only an explicit pick travels; otherwise the Mac uses the provider's default.
      ...(model ? { model } : {}),
      ...(space.mode === "developer" && input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(space.mode !== "developer" && input.collectionId ? { collectionId: input.collectionId } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.contextSkills?.length ? { contextSkills: input.contextSkills } : {}),
    };
    const result = await this.command<StartRunResponse>(CHANNELS.runs.execute, [payload]);
    if (result.success && this.transport) {
      void syncRun(this.transport, backend.backendId, result.data.runId).catch(() => {});
    }
    return result;
  }

  // ── Actions (the control loop's verbs, each an idempotent command) ──

  /**
   * Re-list one provider's skills and commands. The snapshot fetches them once;
   * this is for the moments a stale listing shows: opening the picker, or a
   * plugin installed on the Mac since the phone last connected.
   */
  async getCodexPermissions(cwd?: string): Promise<import("@mains/contracts/codex-permissions").CodexPermissionCatalog> {
    const transport = this.transport;
    if (!transport) throw new Error("Connect to Mains to load Codex permissions.");
    const result = await transport.invoke(CHANNELS.providers.getCodexPermissions, ["codex", cwd]) as ServiceResponse<import("@mains/contracts/codex-permissions").CodexPermissionCatalog>;
    if (this.transport !== transport) throw new Error("The backend connection changed. Reopen permissions.");
    if (!result.success) throw new Error(result.error);
    return result.data;
  }

  async getAntigravityPermissions() {
    const transport = this.transport;
    if (!transport) throw new Error("Connect to Mains to load Antigravity permissions.");
    const result = await transport.invoke(CHANNELS.providers.getMobileSettings, ["antigravity"]) as ServiceResponse<import("@mains/contracts/mobile-provider-settings").MobileProviderSettings>;
    if (this.transport !== transport) throw new Error("The backend connection changed. Reopen permissions.");
    if (!result.success) throw new Error(result.error);
    if (!result.data.antigravityPermissionModes) throw new Error("Antigravity permissions are unavailable on this computer.");
    return result.data.antigravityPermissionModes;
  }

  async refreshContextSources(
    providerId: string,
    workspacePath?: string | null,
  ): Promise<ContextSourcesResult | null> {
    const backendId = this.snapshot.backend?.backendId;
    if (!this.transport || !backendId || !providerId) return null;
    try {
      const [result] = await syncContextSources(
        this.transport,
        backendId,
        [providerId],
        workspacePath,
      );
      return result ?? null;
    } catch (error) {
      return {
        providerId,
        skills: null,
        commands: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  onContextSourcesChanged(listener: (providerId: string) => void): () => void {
    this.contextSourceListeners.add(listener);
    return () => { this.contextSourceListeners.delete(listener); };
  }

  /** Retain backend identity across recovery; a backend switch retires it permanently. */
  captureDecisionOwner() {
    const backendId = this.snapshot.backend?.backendId;
    const owner = createDecisionOwner(() => !!backendId && this.snapshot.backend?.backendId === backendId);
    let off: (() => void) | undefined;
    return { ...owner,
      attach: () => {
        owner.attach(); off?.();
        off = this.subscribe(() => { if (this.snapshot.backend?.backendId !== backendId) owner.retire(); });
      },
      detach: () => { off?.(); off = undefined; owner.detach(); },
    };
  }

  /** Answer an agent's request. The row leaves the projection as soon as the Mac confirms. */
  async respondToApproval(
    requestId: string,
    approved: boolean,
    answer?: string,
    binding?: { backendId: string; approvalToken?: string | null },
  ): Promise<ServiceResponse<void>> {
    const backendId = this.snapshot.backend?.backendId;
    if (binding && binding.backendId !== backendId) return { success: false, error: "The approval backend changed. Reopen the conversation." };
    const body: ToolApprovalResponse = answer === undefined
      ? { requestId, approved }
      : { requestId, approved, answer };
    if (binding?.approvalToken) body.approvalToken = binding.approvalToken;
    const result = await this.command<void>(CHANNELS.runs.toolApprovalResponse, [body]);
    if (result.success && backendId) deletePendingApproval(backendId, requestId, binding?.approvalToken);
    return result;
  }

  /** Send a follow-up message to a finished run; the Mac resumes the session. */
  async continueRun(
    runId: string,
    message: string,
    contextSkills?: SkillSummary[],
    /** Without a snapshot, the Mac keeps the conversation's saved preferences. */
    settings?: ConversationSettings,
    /** Phone-local files serialized for the Mac's attachment pipeline. */
    attachments?: FileAttachment[],
  ): Promise<ServiceResponse<ContinueRunResponse>> {
    const target = this.sendableRun(runId);
    if (!target.ok) return { success: false, error: target.error };
    const { accountId, backendId } = target;
    const payload: ContinueRunPayload = {
      runId,
      accountId,
      message,
      ...(settings ? { conversationSettings: settings } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(contextSkills?.length ? { contextSkills } : {}),
    };
    const result = await this.command<ContinueRunResponse>(CHANNELS.runs.continue, [payload]);
    if (result.success) this.followLatest(backendId, runId);
    return result;
  }

  /**
   * Add a message to an active turn. The host persists the provider's accepted
   * input as a prompt, which the refetch brings into the transcript.
   */
  async steerRun(
    runId: string,
    message: string,
    contextSkills?: SkillSummary[],
    attachments?: FileAttachment[],
  ): Promise<ServiceResponse<RunSteerResponse>> {
    const target = this.sendableRun(runId);
    if (!target.ok) return { success: false, error: target.error };
    const payload: RunSteerPayload = {
      runId,
      accountId: target.accountId,
      // Fresh per message; a retry of this command reuses its commandId instead.
      clientUserMessageId: newCommandId(),
      message,
      ...(attachments?.length ? { attachments } : {}),
      ...(contextSkills?.length ? { contextSkills } : {}),
    };
    const result = await this.command<RunSteerResponse>(CHANNELS.runs.steer, [payload]);
    if (result.success) this.followLatest(target.backendId, runId);
    return result;
  }

  /**
   * Answer the questions Codex asked at the end of a turn. The Mac formats
   * the answers into one message and steers or continues the run with it.
   * `checkOnly` asks whether an earlier, unconfirmed answer arrived, without
   * sending anything.
   */
  async answerAsyncQuestions(
    runId: string,
    artifactId: number,
    answers: string[],
    checkOnly = false,
  ): Promise<ServiceResponse<AnswerAsyncQuestionsResponse>> {
    const target = this.sendableRun(runId);
    if (!target.ok) return { success: false, error: target.error };
    const payload: AnswerAsyncQuestionsPayload = {
      runId,
      accountId: target.accountId,
      artifactId,
      answers,
      ...(checkOnly ? { checkOnly } : {}),
    };
    const result = await this.command<AnswerAsyncQuestionsResponse>(
      CHANNELS.runs.answerAsyncQuestions,
      [payload],
    );
    if (result.success && result.data.accepted) this.followLatest(target.backendId, runId);
    return result;
  }

  /** Record that the user chose not to answer; nothing reaches the agent. */
  async dismissAsyncQuestions(runId: string, artifactId: number): Promise<ServiceResponse<void>> {
    const { accountId, backend } = this.snapshot;
    if (!accountId || !backend) {
      return { success: false, error: "Not connected to Mains on your computer yet" };
    }
    const payload: DismissAsyncQuestionsPayload = { runId, accountId, artifactId };
    return this.command<void>(CHANNELS.runs.dismissAsyncQuestions, [payload]);
  }

  /** After a send lands, follow the run's end and pull it rather than wait for the push. */
  private followLatest(backendId: string, runId: string): void {
    setHistoryFollowing(backendId, runId, true);
    if (this.transport) void syncRun(this.transport, backendId, runId, "latest").catch(() => {});
  }

  /**
   * What sending into one of this backend's runs needs: the account it
   * belongs to, and the user's permission to share the message with that
   * run's AI provider.
   */
  private sendableRun(
    runId: string,
  ): { ok: true; accountId: string; backendId: string } | { ok: false; error: string } {
    const { accountId, backend } = this.snapshot;
    if (!accountId || !backend) {
      return { ok: false, error: "Not connected to Mains on your computer yet" };
    }
    const run = db
      .select({ providerId: runs.providerId })
      .from(runs)
      .where(and(eq(runs.backendId, backend.backendId), eq(runs.id, runId)))
      .get();
    if (!run) {
      return { ok: false, error: "That run is not available on this phone yet" };
    }
    if (
      backend.backendId !== DEMO_BACKEND_ID &&
      !hasAiDataConsent(backend.backendId, run.providerId)
    ) {
      return { ok: false, error: missingAiDataConsentMessage(run.providerId) };
    }
    return { ok: true, accountId, backendId: backend.backendId };
  }

  /** Open a provider-backed branch and wait for the user's next message. */
  async forkRun(
    sourceRunId: string,
    lastTurnId?: string,
  ): Promise<ServiceResponse<ForkRunResponse>> {
    const connection = this.snapshot.connection;
    if (connection.kind !== "connected" || !connection.descriptor.capabilities.includes(IDLE_FORK_CAPABILITY)) {
      return { success: false, error: "Update Mains on the connected computer to fork without sending a message." };
    }
    const target = this.sendableRun(sourceRunId);
    if (!target.ok) return { success: false, error: target.error };
    const payload: ForkRunPayload = { sourceRunId, accountId: target.accountId, ...(lastTurnId !== undefined ? { lastTurnId } : {}) };
    const result = await this.command<ForkRunResponse>(CHANNELS.runs.fork, [payload]);
    if (result.success && this.transport) {
      // The new run has no row in the projection yet; pull it before the
      // screen that is about to open queries for it.
      void syncRun(this.transport, target.backendId, result.data.runId).catch(() => {});
    }
    return result;
  }

  /**
   * Stop a run mid-flight — the desktop's own verb (`runs:abort`, what its
   * composer's stop button calls). The Mac settles the run's status and pushes
   * it; the refetch here is only so the screen does not wait on that round trip.
   */
  async abortRun(runId: string): Promise<ServiceResponse<void>> {
    if (!this.snapshot.backend) {
      return { success: false, error: "Not connected to Mains on your computer yet" };
    }
    const backendId = this.snapshot.backend.backendId;
    const result = await this.command<void>(CHANNELS.runs.abort, [runId]);
    if (result.success && this.transport) {
      void syncRun(this.transport, backendId, runId).catch(() => {});
    }
    return result;
  }

  /** An image artifact's pixels, from the Mac; rejects while it is out of reach. */
  readArtifactImage(artifactId: number, runId?: string): Promise<ArtifactImage> {
    if (!this.isConnected() || !this.transport) {
      return Promise.reject(new Error("Connect to Mains on your computer to load this image"));
    }
    return readArtifactImage(this.transport, artifactId, runId);
  }

  readAttachmentImage(runId: string, attachmentId: string): Promise<ArtifactImage> {
    if (!this.isConnected() || !this.transport) return Promise.reject(new Error("Connect to Mains on your computer to load this image"));
    return readAttachmentImage(this.transport, runId, attachmentId);
  }

  /** A Markdown file linked from one Work/Chat transcript. */
  readRunTextFile(runId: string, filePath: string): Promise<RunTextFile> {
    if (!this.isConnected() || !this.transport) {
      return Promise.reject(new Error("Connect to Mains on your computer to load this document"));
    }
    return readRunTextFile(this.transport, runId, filePath);
  }

  readHistoryContent(request: ReadRunHistoryContentPayload): Promise<RunHistoryContentPage> {
    if (!this.isConnected() || !this.transport) return Promise.reject(new Error("Connect to Mains to read the full content"));
    return readHistoryContent(this.transport, request);
  }

  async listRunOutputs(request: ListRunOutputsPayload): Promise<RunOutputsPage> {
    const backendId = this.snapshot.backend?.backendId;
    if (!backendId || !this.isConnected() || !this.transport) throw new Error("Connect to Mains on your computer to load its outputs");
    const result = await this.transport.invoke(CHANNELS.runs.listOutputs, [request]);
    if (!result.success) throw new Error(result.error);
    if (this.snapshot.backend?.backendId !== backendId) throw new Error("The connected computer changed");
    const page = result.data as RunOutputsPage;
    rememberOutputs(backendId, page.items);
    return page;
  }

  async readOutputFile(request: ReadRunOutputPayload, expectedBackendId = this.snapshot.backend?.backendId): Promise<RunOutputChunk> {
    if (this.snapshot.backend?.backendId !== expectedBackendId) throw new Error("The connected computer changed");
    if (!this.isConnected() || !this.transport) throw new Error("Connect to Mains on your computer to download this file");
    const result = await this.transport.invoke(CHANNELS.runs.readOutputFile, [request]);
    if (this.snapshot.backend?.backendId !== expectedBackendId) throw new Error("The connected computer changed");
    if (!result.success) throw new Error(result.error);
    return result.data as RunOutputChunk;
  }

  async describeAttachmentFile(runId: string, attachmentId: string): Promise<RunAttachmentFile> {
    const backendId = this.snapshot.backend?.backendId;
    if (!backendId || !this.isConnected() || !this.transport) throw new Error("Connect to Mains on your computer to open this attachment");
    let hint: AttachmentFileHint | null = cachedAttachment(backendId, runId, attachmentId)?.output ?? null;
    if (!hint) {
      const rows = db.select({ metadataJson: sql<string | null>`CASE WHEN length(${runArtifacts.metadataJson}) <= 16384 THEN ${runArtifacts.metadataJson} ELSE NULL END` })
        .from(runArtifacts).where(and(eq(runArtifacts.backendId, backendId), eq(runArtifacts.runId, runId), eq(runArtifacts.kind, "user-prompt"), sql`instr(${runArtifacts.metadataJson}, ${attachmentId}) > 0`)).limit(20).all();
      for (const row of rows) {
        try { hint = parsePromptDocuments(JSON.parse(row.metadataJson ?? "{}").attachments, runId).find((document) => document.attachmentId === attachmentId) ?? null; } catch { /* A damaged cached descriptor cannot authorize a legacy download. */ }
        if (hint) break;
      }
    }
    const file = await this.attachmentFiles.describe(this.transport, backendId, runId, attachmentId, hint);
    if (this.snapshot.backend?.backendId !== backendId) throw new Error("The connected computer changed");
    rememberAttachment(backendId, file);
    return file;
  }

  async readAttachmentChunk(request: ReadRunAttachmentPayload, expectedBackendId: string): Promise<RunOutputChunk> {
    if (this.snapshot.backend?.backendId !== expectedBackendId) throw new Error("The connected computer changed");
    if (!this.isConnected() || !this.transport) throw new Error("Connect to Mains on your computer to download this attachment");
    const result = await this.attachmentFiles.readChunk(this.transport, expectedBackendId, request);
    if (this.snapshot.backend?.backendId !== expectedBackendId) throw new Error("The connected computer changed");
    return result;
  }

  /** The transcript on screen — its events trigger refetches; others wait. */
  async pageRunHistory(runId: string, direction: "older" | "newer" | "latest" | "refresh"): Promise<void> {
    const backendId = this.snapshot.backend?.backendId;
    if (!this.transport || !backendId) throw new Error("Connect to Mains to load conversation history");
    await syncRun(this.transport, backendId, runId, direction);
  }

  openRun(runId: string): void {
    if (this.viewingRunId && this.viewingRunId !== runId) {
      clearStreamingMessages(this.viewingRunId);
    }
    this.viewingRunId = runId;
    const backendId = this.snapshot.backend?.backendId;
    if (this.isConnected() && this.transport && backendId) {
      void syncRun(this.transport, backendId, runId).catch(() => {});
    }
  }

  closeRun(runId: string): void {
    if (this.viewingRunId === runId) {
      this.viewingRunId = null;
      clearStreamingMessages(runId);
    }
  }

  /**
   * Retry the same command identity after connection loss, within one backend
   * and deadline. The backend reserves a receipt before effects; interrupted
   * results remain uncertain instead of being executed again.
   * A `success: false` reply is an answer, not a reason to retry.
   */
  async command<T = unknown>(
    channel: string,
    args: unknown[] = [],
    options: { timeoutMs?: number; backendId?: string } = {},
  ): Promise<ServiceResponse<T>> {
    const backendId = options.backendId ?? this.snapshot.backend?.backendId;
    return deliverCommand<T>({
      waitForConnected: (deadline) => this.waitForConnected(deadline),
      isCurrent: () => this.snapshot.backend?.backendId === backendId,
    }, channel, args, newCommandId(), options.timeoutMs);
  }

  /** Resolve with the live transport once the session is `connected`. */
  private waitForConnected(deadline: number): Promise<WsTransport> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        const { connection } = this.snapshot;
        if (connection.kind === "connected" && this.transport) {
          resolve(this.transport);
          return true;
        }
        if (
          connection.kind === "idle" ||
          connection.kind === "authBlocked" ||
          connection.kind === "incompatible"
        ) {
          reject(new Error(`Not connected to Mains on your computer (${connection.kind})`));
          return true;
        }
        return false;
      };
      if (check()) return;
      const unsubscribe = this.subscribe(() => {
        if (check()) {
          clearTimeout(timer);
          unsubscribe();
        }
      });
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error("Timed out waiting for the connection"));
      }, Math.max(0, deadline - Date.now()));
    });
  }

  /** Pull a fresh snapshot now (pull-to-refresh, "sync now"). */
  async refresh(): Promise<void> {
    const backendId = this.snapshot.backend?.backendId;
    if (!this.isConnected() || !this.transport || !backendId) {
      this.supervisor?.retry();
      return;
    }
    if (this.snapshot.refreshing) return;
    this.publish({ ...this.snapshot, refreshing: true });
    try {
      await syncSnapshot(this.transport, backendId);
      if (this.viewingRunId) await syncRun(this.transport, backendId, this.viewingRunId);
      this.publish({ ...this.snapshot, lastSyncedAt: new Date(), refreshing: false });
    } catch (error) {
      this.publish({ ...this.snapshot, refreshing: false });
      throw error;
    }
  }

  /** Drop the current failure and try the Mac again now — the settings screen's "try again". */
  retry(): void {
    this.supervisor?.retry();
  }

  private isConnected(): boolean {
    return this.snapshot.connection.kind === "connected";
  }

  private publish(snapshot: SessionSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}

export const backendSession = new BackendSession();

export function useSession(): SessionSnapshot {
  return useSyncExternalStore(
    backendSession.subscribe,
    backendSession.getSnapshot,
    backendSession.getSnapshot,
  );
}
