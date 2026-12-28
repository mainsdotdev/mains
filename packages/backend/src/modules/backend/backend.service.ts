import { getLocalBackendId } from "../../db/backend-identity";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { MOBILE_MATE_INFO_CAPABILITY, MOBILE_MATE_MODEL_EDITING_CAPABILITY, MOBILE_MATE_PINNING_CAPABILITY, MOBILE_MATE_RUNTIME_SETTINGS_CAPABILITY, MOBILE_MATE_TEAM_CREATION_CAPABILITY } from "@mains/contracts/assistants";
import { CHANNELS } from "@mains/contracts/channels";
import { CONVERSATION_SHARE_CAPABILITY } from "@mains/contracts/conversation-share";
import { MOBILE_GOAL_CONTROLS_CAPABILITY, MOBILE_GOAL_SUMMARY_CAPABILITY } from "@mains/contracts/provider-goals";
import { MATE_REALTIME_CONVERSATION_CAPABILITY, REALTIME_CONVERSATION_MODE_CAPABILITY } from "@mains/contracts/realtime";
import { WORKSPACE_FILE_SEARCH_CAPABILITY } from "@mains/contracts/search";
import { MOBILE_ROUTINE_CALENDAR_EDITING_CAPABILITY, PULSE_SCHEDULE_CAPABILITY, ROUTINE_MONTHLY_CAPABILITY, ROUTINE_SCHEDULE_CAPABILITY } from "@mains/contracts/routine-schedule";
import { MOBILE_PLAN_DECISION_CAPABILITY } from "@mains/contracts/plan-decision";
import { CLAUDE_MESSAGE_FORK_CAPABILITY, IDLE_FORK_CAPABILITY, SIDE_CHAT_CAPABILITY } from "@mains/contracts/runs";
import { CHAT_WORKTREE_CAPABILITY } from "@mains/contracts/workspace-intake";
import { MOBILE_PLUGIN_ICONS_CAPABILITY } from "@mains/contracts/plugin-icons";
import { MOBILE_PROVIDER_SETTINGS_CAPABILITY } from "@mains/contracts/mobile-provider-settings";
import { MOBILE_HOME_CARDS_CAPABILITY, MANAGED_CLAUDE_HOME_CARDS_CAPABILITY, MANAGED_HOME_CARD_FEED_CAPABILITY, MANAGED_HOME_CARD_SETTINGS_CAPABILITY } from "@mains/contracts/mobile-home-cards";
import { WS_PROTOCOL_VERSION } from "@mains/contracts/ws-protocol";
import { assertAuthActive, createAuthFence, createAuthGrants } from "@mains/contracts/auth-lifecycle";
import { registeredChannels } from "../../ipc-kit";
import { PENDING_COMMAND_RESULT } from "../../ipc-kit/command-delivery";
import { generateToken, hashToken } from "../../ipc-kit/ws-auth";
import { backendRepo } from "./backend.repo";
import { parseDeviceName, parsePairDeviceInput } from "./backend.validation";
import { getBackendRuntime } from "../../runtime/backend-runtime";
import type {
  BackendDescriptor,
  PairDeviceResult,
  PairedDevice,
  PairedDeviceAccess,
  PairedDeviceRecord,
  PairingCode,
} from "./backend.dto";

/**
 * What a paired device may invoke. Read-only for now: every mutation waits for
 * the commandId/receipt contract (mobile plan, phase 4) so a command retried
 * after a dropped connection can't run twice. Terminal, filesystem, git and
 * settings stay off this list for good — a phone in the wrong hands must not
 * become a shell on the Mac. Enforced by the WS router before any handler runs.
 */
export const PAIRED_DEVICE_CHANNELS: ReadonlySet<string> = new Set([
  CHANNELS.backend.describe,
  CHANNELS.backend.mobileHomeCards,
  CHANNELS.backend.homeCardFeed,
  CHANNELS.backend.homeCardDoneStatus,
  CHANNELS.backend.getHomeCardSettings,
  CHANNELS.backend.listHomeCardSources,
  CHANNELS.account.get,
  CHANNELS.search.conversations,
  CHANNELS.search.workspaceFiles,
  CHANNELS.assistants.mobileDirectory,
  CHANNELS.assistants.mobileAssignment,
  CHANNELS.assistants.mobileMemory,
  CHANNELS.assistants.mobileAssignments,
  CHANNELS.assistants.mobileRoutines,
  CHANNELS.assistants.mobileSkills,
  CHANNELS.assistants.conversations,
  // Narrow Atlas readers return identities and bounded content, never host paths.
  CHANNELS.atlas.mobileLibrary,
  CHANNELS.atlas.readMobilePage,
  CHANNELS.atlas.readMobilePageCover,
  CHANNELS.atlas.readMobilePageImage,
  CHANNELS.atlas.describeMobileFile,
  CHANNELS.atlas.readMobileSaveStatus,
  CHANNELS.atlas.readMobileFile,
  CHANNELS.atlas.readMobileImage,
  CHANNELS.atlas.readMobileBookmark,
  CHANNELS.atlas.mobileTrash,
  CHANNELS.atlas.mobileTags,
  CHANNELS.atlas.readMobileTags,
  CHANNELS.runs.getAll,
  CHANNELS.runs.listActive,
  CHANNELS.runs.listRecent,
  CHANNELS.runs.listArchived,
  CHANNELS.runs.listPinned,
  CHANNELS.runs.listChatSections,
  CHANNELS.runs.listMobileCodeChats,
  CHANNELS.runs.getById,
  CHANNELS.runs.getDetails,
  CHANNELS.runs.getHistory,
  CHANNELS.runs.readHistoryContent,
  CHANNELS.runs.getShare,
  CHANNELS.runs.getByWorkspace,
  // A single Markdown link contained inside its run's managed directory or
  // provider artifact directory. This does not expose fileExplorer:*.
  CHANNELS.runs.readTextFile,
  CHANNELS.runs.listOutputs,
  CHANNELS.runs.getQueue,
  CHANNELS.runs.mobileHandoffTargets,
  CHANNELS.runs.readOutputFile,
  CHANNELS.runs.listPendingApprovals,
  CHANNELS.runTurns.getByRun,
  CHANNELS.runToolCalls.getByRun,
  CHANNELS.runToolCalls.getOutput,
  CHANNELS.runArtifacts.getByRun,
  // The pixels behind an image artifact, scaled down on the way — the one
  // thing a transcript needs that its rows don't carry.
  CHANNELS.runArtifacts.readImage,
  CHANNELS.runArtifacts.readAttachmentImage,
  CHANNELS.runArtifacts.readAttachmentFile,
  CHANNELS.runArtifacts.describeAttachmentFile,
  CHANNELS.runArtifacts.readAttachmentChunk,
  CHANNELS.runContext.getByRun,
  CHANNELS.workspace.list,
  CHANNELS.workspace.get,
  // The Code sidebar's workspace rows: current branch and the last diff's size.
  CHANNELS.workspace.listGitStates,
  CHANNELS.workspace.getLatestDiffSummary,
  CHANNELS.projects.list,
  CHANNELS.projects.get,
  CHANNELS.collections.list,
  // Starting a run needs a target: spaces carry provider + mode, providers
  // say which of them are enabled.
  CHANNELS.space.getAll,
  CHANNELS.providers.getEnabled,
  CHANNELS.providers.getMobileSettings,
  // The composer's model picker: what each provider can run, with the effort
  // levels each model supports.
  CHANNELS.providers.getModels,
  CHANNELS.providers.getRealtimeVoices,
  // The composer's context picker: the skills and slash commands a provider
  // offers, so a phone can attach one the way the desktop's "@" menu does.
  // Read-only listings — installing or editing a skill stays off this list.
  CHANNELS.providers.getSkills,
  CHANNELS.providers.getMobilePluginIcons,
  CHANNELS.providers.getCodexPermissions,
  CHANNELS.providers.getMobileGoalSummary,
  CHANNELS.providers.getCommands,
]);

/**
 * Mutations a paired device may issue — only with a `commandId`, which the WS
 * router turns into exactly-once semantics through `command_receipts`. The
 * control loop's verbs — answer a request or a question, continue or steer a
 * run, start one, branch one, stop one — plus the picker writes the composer
 * needs, plus narrow saves of existing conversation files/bookmark URLs into
 * Atlas and organizing permanent Atlas favorites, projects, tags and Trash.
 * Workspace changes operate on existing workspace identities. Arbitrary
 * filesystem paths, general Git commands, terminal and settings stay out.
 */
export const PAIRED_DEVICE_COMMANDS: ReadonlySet<string> = new Set([
  CHANNELS.backend.setHomeCardDone,
  CHANNELS.backend.setHomeCardSettings,
  CHANNELS.assistants.create,
  CHANNELS.assistants.createTeam,
  CHANNELS.assistants.setupProfile,
  CHANNELS.assistants.prepareWelcome,
  CHANNELS.assistants.respondWelcome,
  CHANNELS.assistants.send,
  CHANNELS.assistants.mobileManage,
  CHANNELS.assistants.mobileGenerateSkill,
  CHANNELS.assistants.mobileSaveSkill,
  CHANNELS.atlas.updateMobileItem,
  CHANNELS.atlas.setMobileTrash,
  CHANNELS.atlas.deleteMobileTrash,
  CHANNELS.atlas.setMobileTags,
  CHANNELS.atlas.editMobileBookmark,
  CHANNELS.atlas.saveMobileFile,
  CHANNELS.atlas.saveMobileBookmark,
  CHANNELS.runs.createRealtimeConversation,
  CHANNELS.runs.startRealtime,
  CHANNELS.runs.stopRealtime,
  CHANNELS.runs.toolApprovalResponse,
  CHANNELS.runs.decidePlan,
  CHANNELS.runs.continue,
  CHANNELS.runs.execute,
  // Branching a run reaches no further than continuing one: the fork inherits
  // the source's workspace, mode and policy snapshot wholesale, so a device
  // can't widen its own reach by forking.
  CHANNELS.runs.fork,
  CHANNELS.runs.handoffInPlace,
  // The same owned-record retirement and collection-membership operations as
  // desktop, guarded by the existing durable command receipt at the WS seam.
  CHANNELS.runs.archive,
  CHANNELS.runs.delete,
  CHANNELS.runs.moveToCollection,
  CHANNELS.runs.rename,
  CHANNELS.runs.setPinned,
  CHANNELS.runs.createShare,
  CHANNELS.runs.revokeShare,
  CHANNELS.workspace.mobileManage,
  // Stopping a run you can already start and continue takes nothing further —
  // it only ends work the device itself asked for.
  CHANNELS.runs.abort,
  // A message for the turn already running: the same payload and owner checks
  // as a continuation, delivered before the turn ends rather than after it.
  CHANNELS.runs.steer,
  // Recover a previously accepted queue/steer input by its original identity.
  // This can persist the provider's acceptance projection, so it is a command.
  CHANNELS.runs.inputStatus,
  // Codex's end-of-turn questions. Answering one sends a formatted message
  // through that same steer/continue seam; dismissing only records that the
  // user chose not to answer.
  CHANNELS.runs.answerAsyncQuestions,
  CHANNELS.runs.dismissAsyncQuestions,
  // Only next-message model/config preferences; general runs:update stays private.
  CHANNELS.runs.updateConversationSettings,
  // Legacy paired clients still store their mode on the Space.
  CHANNELS.space.update,
  // The composer toolbar's settings (effort, permission mode, fast / goal /
  // plan) as one narrow patch: `providers:update` replaces the whole config,
  // credentials included, and stays desktop-only.
  CHANNELS.providers.updateRunSettings,
  CHANNELS.providers.setMobileClaudeOutputStyle,
  CHANNELS.providers.changeMobileGoal,
]);

/**
 * Pushes a paired device receives. Everything else emitted on the bus —
 * terminal output, settings, window chrome — stays between the desktop's own
 * processes: the WebSocket sink drops events off this list for device
 * connections. Exactly the channels the phone subscribes to.
 */
export const PAIRED_DEVICE_EVENTS: ReadonlySet<string> = new Set([
  CHANNELS.backend.homeCardsChanged,
  CHANNELS.backend.claudeHomeCardsChanged,
  CHANNELS.assistants.changed,
  CHANNELS.atlas.changed,
  CHANNELS.runs.realtimeEvent,
  CHANNELS.runs.queueChanged,
  CHANNELS.runs.chatSectionsChanged,
  CHANNELS.runs.statusChanged,
  CHANNELS.runs.updated,
  CHANNELS.runs.ephemeralEvent,
  CHANNELS.runs.eventPersisted,
  CHANNELS.runs.toolApprovalRequest,
  CHANNELS.runs.toolApprovalResolved,
  CHANNELS.runs.diffUpdated,
  CHANNELS.providers.modelsUpdated,
  CHANNELS.providers.mobileGoalChanged,
  CHANNELS.providers.skillsUpdated,
  CHANNELS.workspace.gitStateChanged,
  CHANNELS.workspace.changed,
]);

/** Receipts older than this are forgotten; a device never retries that late. */
const COMMAND_RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * This install as a backend: who it is, and who may talk to it.
 *
 * **Identity** — `backendId`, minted once and persisted for good, plus the
 * descriptor a remote client reads first (`backend:describe`).
 *
 * **Trust** — pairing, with two credentials deliberately different in lifetime:
 *  - a **pairing code** — minted by the desktop, shown as a QR, valid for five
 *    minutes and for exactly one exchange. Lives only in memory: a restart
 *    during the window just means showing a new QR.
 *  - a **device token** — what the code is exchanged for. Long-lived, stored on
 *    the device, stored here only as a hash, revocable per device from the
 *    desktop. Presented on every WS handshake in place of the shared pairing
 *    token (see ws-server-host `verifyDeviceToken`).
 *
 * The desktop reaches the pairing side through the localBackend module (which
 * owns the exposure pairing rides on); the WS host reaches it through the hooks
 * localBackend/serve inject. See docs/design/mobile-app.md (§5.3, §10.1).
 *
 * Throw-style: methods return plain values and throw on failure; the
 * ServiceResponse envelope is applied by handle() / the localBackend handlers
 * at the IPC seam.
 */

// ── Identity ──

/** Namespace part of a `"domain:action"` channel. */
function namespaceOf(channel: string): string {
  return channel.split(":")[0];
}

function machineName(): string {
  return hostname().replace(/\.local$/i, "");
}

// Two clients describing an un-minted backend at once must not each mint their
// own id (the last write would win and the other client would key its saved
// backend on an id that never persists). Share the in-flight mint instead.

// ── Pairing codes ──

const CODE_TTL_MS = 5 * 60 * 1000;

const pairingCodes = createAuthGrants<true>(32);
const deviceAuth = createAuthFence();

/** Retire every outstanding/preparing grant when its host authority ends. */
export function clearPairingCodes(): void {
  pairingCodes.clear(); deviceAuth.clear();
}

/**
 * The link a QR encodes. The secret rides in the fragment so it never lands in
 * a request log should the link ever be opened as an https URL.
 */
export function buildPairingLink(params: {
  code: string;
  name: string;
  endpoints: string[];
}): string {
  const query = new URLSearchParams();
  query.set("code", params.code);
  query.set("name", params.name);
  for (const endpoint of params.endpoints) query.append("endpoint", endpoint);
  return `mains://pair#${query.toString()}`;
}

function toPairedDevice(record: PairedDeviceRecord): PairedDevice {
  return {
    id: record.id,
    name: record.name,
    platform: record.platform,
    appVersion: record.appVersion,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
  };
}

export const backendService = {
  // ── Identity ──

  /** This install's stable id — minted on first use, then persisted for good. */
  async getBackendId(): Promise<string> {
    return getLocalBackendId();
  },

  /**
   * A paired device sees only the namespaces it may actually reach, so the
   * phone can hide features (terminal, files) it would be refused anyway.
   */
  async describe(
    options: { pairedDevice?: boolean } = {},
  ): Promise<BackendDescriptor> {
    const backendId = await this.getBackendId();
    const served = registeredChannels();
    const reachable = options.pairedDevice
      ? served.filter(
          (channel) =>
            PAIRED_DEVICE_CHANNELS.has(channel) || PAIRED_DEVICE_COMMANDS.has(channel),
        )
      : served;
    const namespaces = reachable.map(namespaceOf);
    if ([CHANNELS.pulse.createRoutine, CHANNELS.pulse.update].every(channel => reachable.includes(channel))) {
      namespaces.push(ROUTINE_SCHEDULE_CAPABILITY, ROUTINE_MONTHLY_CAPABILITY);
    }
    if ([CHANNELS.pulse.create, CHANNELS.pulse.update].every(channel => reachable.includes(channel))) {
      namespaces.push(PULSE_SCHEDULE_CAPABILITY);
    }
    const mateInfoChannels = [CHANNELS.assistants.mobileMemory, CHANNELS.assistants.mobileAssignments,
      CHANNELS.assistants.mobileRoutines, CHANNELS.assistants.mobileManage];
    if (mateInfoChannels.every(channel => reachable.includes(channel))) {
      namespaces.push(MOBILE_MATE_INFO_CAPABILITY, MOBILE_MATE_MODEL_EDITING_CAPABILITY, "mobileRoutineCalendar", MOBILE_ROUTINE_CALENDAR_EDITING_CAPABILITY);
      if ([CHANNELS.assistants.mobileSkills, CHANNELS.assistants.mobileGenerateSkill, CHANNELS.assistants.mobileSaveSkill].every(channel => reachable.includes(channel))) {
        namespaces.push(MOBILE_MATE_RUNTIME_SETTINGS_CAPABILITY);
      }
      if (reachable.includes(CHANNELS.assistants.mobileDirectory) && served.includes(CHANNELS.assistants.setPinned)) {
        namespaces.push(MOBILE_MATE_PINNING_CAPABILITY);
      }
    }
    if (reachable.includes(CHANNELS.assistants.createTeam)) namespaces.push(MOBILE_MATE_TEAM_CREATION_CAPABILITY);
    if (!options.pairedDevice && [CHANNELS.runs.execute, CHANNELS.runs.listRecent].every(channel => reachable.includes(channel))) {
      namespaces.push(SIDE_CHAT_CAPABILITY);
    }
    if (reachable.includes(CHANNELS.workspace.createFromSource)) namespaces.push(CHAT_WORKTREE_CAPABILITY);
    if (reachable.includes(CHANNELS.runs.createRealtimeConversation) && reachable.includes(CHANNELS.runs.startRealtime)) {
      namespaces.push(MATE_REALTIME_CONVERSATION_CAPABILITY, REALTIME_CONVERSATION_MODE_CAPABILITY);
    }
    if (reachable.includes(CHANNELS.providers.getMobileGoalSummary)) namespaces.push(MOBILE_GOAL_SUMMARY_CAPABILITY);
    if (reachable.includes(CHANNELS.search.workspaceFiles)) namespaces.push(WORKSPACE_FILE_SEARCH_CAPABILITY);
    if (reachable.includes(CHANNELS.runs.decidePlan)) namespaces.push(MOBILE_PLAN_DECISION_CAPABILITY);
    if (reachable.includes(CHANNELS.runs.fork)) namespaces.push(IDLE_FORK_CAPABILITY, CLAUDE_MESSAGE_FORK_CAPABILITY);
    if (reachable.includes(CHANNELS.runs.mobileHandoffTargets) && reachable.includes(CHANNELS.runs.handoffInPlace)) {
      namespaces.push("mobileHandoffInPlace");
    }
    if (reachable.includes(CHANNELS.providers.getMobilePluginIcons)) namespaces.push(MOBILE_PLUGIN_ICONS_CAPABILITY);
    if ([CHANNELS.providers.getMobileSettings, CHANNELS.providers.setMobileClaudeOutputStyle]
      .every(channel => reachable.includes(channel))) namespaces.push(MOBILE_PROVIDER_SETTINGS_CAPABILITY);
    if (options.pairedDevice && reachable.includes(CHANNELS.backend.mobileHomeCards)) {
      namespaces.push(MOBILE_HOME_CARDS_CAPABILITY);
    }
    if (options.pairedDevice && [CHANNELS.backend.homeCardFeed, CHANNELS.backend.setHomeCardDone, CHANNELS.backend.homeCardDoneStatus]
      .every(channel => reachable.includes(channel))) namespaces.push(MANAGED_HOME_CARD_FEED_CAPABILITY);
    if ([CHANNELS.backend.getHomeCardSettings, CHANNELS.backend.listHomeCardSources,
      CHANNELS.backend.setHomeCardSettings].every(channel => reachable.includes(channel))) {
      if (options.pairedDevice && reachable.includes(CHANNELS.backend.homeCardFeed)) {
        namespaces.push(MANAGED_HOME_CARD_SETTINGS_CAPABILITY);
      }
      if (!options.pairedDevice || namespaces.includes(MANAGED_HOME_CARD_FEED_CAPABILITY)) {
        namespaces.push(MANAGED_CLAUDE_HOME_CARDS_CAPABILITY);
      }
    }
    if ([CHANNELS.runs.listPinned, CHANNELS.runs.rename, CHANNELS.runs.setPinned].every(channel => reachable.includes(channel))) {
      namespaces.push("mobileChatOrganization", "mobileCodePins");
    }
    if ([CHANNELS.runs.getShare, CHANNELS.runs.createShare, CHANNELS.runs.revokeShare].every(channel => reachable.includes(channel))) {
      namespaces.push(CONVERSATION_SHARE_CAPABILITY);
    }
    if (reachable.includes(CHANNELS.runs.listChatSections) && reachable.includes(CHANNELS.runs.listMobileCodeChats)) {
      namespaces.push("mobileCodeSidebar");
    }
    if ([CHANNELS.runs.continue, CHANNELS.runs.steer, CHANNELS.runs.fork, CHANNELS.runs.updateConversationSettings].every(channel => reachable.includes(channel))) {
      namespaces.push("mobileRunTargets");
    }
    if (reachable.includes(CHANNELS.workspace.mobileManage)) namespaces.push("mobileWorkspaceManagement");
    if (reachable.includes(CHANNELS.providers.getMobileGoalSummary) && reachable.includes(CHANNELS.providers.changeMobileGoal)) {
      namespaces.push(MOBILE_GOAL_CONTROLS_CAPABILITY);
    }
    const capabilities = [...new Set(namespaces)].sort();
    return {
      backendId,
      name: machineName(),
      appVersion: getBackendRuntime().getAppVersion(),
      protocolVersion: WS_PROTOCOL_VERSION,
      capabilities,
      serverTime: new Date().toISOString(),
    };
  },

  // ── Pairing ──

  /**
   * Mint a one-time code. `endpoints` are the URLs a phone could reach this
   * backend on (http(s)://host:port), most private first.
   */
  async createPairingCode(endpoints: string[]): Promise<PairingCode> {
    const signal = pairingCodes.signal;
    if (endpoints.length === 0) {
      throw new Error(
        "No address a device could reach — turn on network access or Tailscale HTTPS first",
      );
    }
    const { name } = await this.describe();
    assertAuthActive(signal, "Pairing request is no longer active");
    const now = Date.now();
    const code = generateToken();
    const expiresAt = now + CODE_TTL_MS;
    pairingCodes.issue(hashToken(code), true, expiresAt);
    return {
      code,
      link: buildPairingLink({ code, name, endpoints }),
      expiresAt: new Date(expiresAt),
    };
  },

  /** Exchange a code for a device token. The code is spent whether or not the insert succeeds. */
  async pairDevice(input: unknown): Promise<PairDeviceResult> {
    const parsed = parsePairDeviceInput(input);
    const signal = pairingCodes.signal;
    if (!pairingCodes.take(hashToken(parsed.code))) {
      throw new Error("Pairing code is invalid or has expired");
    }
    const backend = await this.describe();
    assertAuthActive(signal, "Pairing request is no longer active");
    const deviceToken = generateToken();
    const deviceId = randomUUID();
    await backendRepo.insertPairedDevice({
      id: deviceId,
      name: parsed.deviceName,
      platform: parsed.platform,
      appVersion: parsed.appVersion ?? null,
      tokenHash: hashToken(deviceToken),
    });
    if (signal.aborted) {
      await backendRepo.revokePairedDevice(deviceId);
      assertAuthActive(signal, "Pairing request is no longer active");
    }
    return { deviceId, deviceToken, backend };
  },

  /** Resolve a presented device token, recording the sighting. Null when unknown or revoked. */
  async verifyDeviceToken(token: string): Promise<PairedDeviceAccess | null> {
    const current = deviceAuth.observe();
    const device = await backendRepo.findActivePairedDeviceByTokenHash(
      hashToken(token),
    );
    if (!device || !current(device.id)) return null;
    await backendRepo.touchPairedDeviceLastSeen(device.id);
    if (!current(device.id)) return null;
    return {
      deviceId: device.id,
      platform: device.platform,
      channels: PAIRED_DEVICE_CHANNELS,
      commandChannels: PAIRED_DEVICE_COMMANDS,
      eventChannels: PAIRED_DEVICE_EVENTS,
    };
  },

  // ── Command receipts (the WS router's idempotency store) ──

  commandReceipts: {
    find(deviceId: string, commandId: string): Promise<string | null> {
      return backendRepo.findCommandReceipt(deviceId, commandId);
    },
    reserve(deviceId: string, commandId: string, channel: string, result: string): Promise<boolean> {
      return backendRepo.insertCommandReceipt({ deviceId, commandId, channel, result });
    },
    async record(
      deviceId: string,
      commandId: string,
      channel: string,
      result: string,
    ): Promise<void> {
      await backendRepo.completeCommandReceipt(deviceId, commandId, channel, PENDING_COMMAND_RESULT, result);
      // Piggyback the sweep on writes: cheap (indexed) and needs no timer.
      await backendRepo.pruneCommandReceipts(new Date(Date.now() - COMMAND_RECEIPT_TTL_MS));
    },
  },

  async listPairedDevices(): Promise<PairedDevice[]> {
    const records = await backendRepo.listActivePairedDevices();
    return records.map(toPairedDevice);
  },

  /**
   * Give a paired device the owner's name for it. iOS hands pairing only the
   * model family ("iPad") and Android a model code, so this is how a list of
   * two iPhones becomes one you can tell apart.
   */
  async renamePairedDevice(id: string, name: unknown): Promise<PairedDevice> {
    const record = await backendRepo.renamePairedDevice(
      id,
      parseDeviceName(name),
    );
    if (!record) throw new Error("Paired device not found");
    return toPairedDevice(record);
  },

  async revokePairedDevice(id: string): Promise<void> {
    deviceAuth.retire(id);
    const revoked = await backendRepo.revokePairedDevice(id);
    if (!revoked) throw new Error("Paired device not found");
  },
};
