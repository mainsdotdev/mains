import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  CONVERSATION_SHARE_ID,
  CONVERSATION_SHARE_LIFETIME_MS,
  CONVERSATION_SHARE_MAX_BYTES,
  CONVERSATION_SHARE_NONCE_BYTES,
  CONVERSATION_SHARE_TOKEN,
  CONVERSATION_SHARE_UPLOAD_TIMEOUT_MS,
  CONVERSATION_SHARE_VERSION,
  DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME,
  DEFAULT_CONVERSATION_SHARE_URL,
  conversationShareBinding,
  isConversationSharePreviewTheme,
  type ConversationShare,
  type ConversationShareTarget,
  type CreateConversationSharePayload,
  type EncryptedConversationShare,
} from "@mains/contracts/conversation-share";
import { getBackendRuntime } from "../../runtime/backend-runtime";
import { listShareFiles, readShareFiles, shareFileSelections, type ReadShareOutputs } from "./run-share-files";
import { runShareRepo, type RunShareRow } from "./run-share.repo";
import { readShareSnapshot, shareSource } from "./run-share-snapshot";

const pendingRuns = new Set<string>();

function serviceOrigin(value: string): string {
  try {
    const url = new URL(value);
    const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol === "https:" || loopback) && !url.username && !url.password &&
        !url.hash && !url.search && url.pathname === "/") return url.origin;
  } catch { /* Invalid configuration. */ }
  throw new Error("Set MAINS_CHAT_SHARE_URL to a valid HTTPS origin.");
}

async function publishingToken(origin: string, create: boolean): Promise<string> {
  const storage = getBackendRuntime().secretStorage;
  if (!await storage.isEncryptionAvailable()) throw new Error("Secure credential storage is unavailable.");
  let protectedToken = runShareRepo.credential(origin);
  if (!protectedToken && create) {
    const token = await storage.encryptString(randomBytes(32).toString("base64url"));
    runShareRepo.saveCredential(origin, token);
    protectedToken = runShareRepo.credential(origin);
  }
  if (!protectedToken) throw new Error("The publishing credential is unavailable.");
  const token = await storage.decryptString(protectedToken);
  if (!CONVERSATION_SHARE_TOKEN.test(token)) throw new Error("The publishing credential could not be read.");
  return token;
}

async function request(row: RunShareRow, method: "PUT" | "DELETE", signal?: AbortSignal) {
  const origin = serviceOrigin(row.origin);
  const token = await publishingToken(origin, false);
  const media = method === "PUT" ? runShareRepo.media(row.id) : undefined;
  const path = `/v1/shares/${row.id}`;
  const send = async (uploadMedia: boolean) => {
    const timeout = AbortSignal.timeout(uploadMedia ? CONVERSATION_SHARE_UPLOAD_TIMEOUT_MS : 10_000);
    let response: Response;
    try {
      response = await fetch(new URL(uploadMedia ? `${path}/media` : path, origin), {
        method, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": uploadMedia ? "application/octet-stream" : "application/json",
        },
        ...(method === "PUT" ? { body: uploadMedia ? Uint8Array.from(media!) : row.envelope } : {}),
      });
    } catch {
      throw new Error("The sharing service could not be reached. Open sharing to try again.");
    }
    await response.body?.cancel().catch(() => {});
    if (response.status === 204) return;
    if (response.status === 429) throw new Error("The sharing service is busy or this installation has too many active links.");
    if (method === "PUT" && response.status === 410) {
      runShareRepo.remove(row.id);
      throw new Error("This share link was turned off. Reopen sharing to create a new one.");
    }
    if (!uploadMedia && response.status === 400 && (row.linkPreview || media)) {
      runShareRepo.remove(row.id);
      if (row.linkPreview) throw new Error("This sharing service needs an update to publish link previews.");
      throw new Error("This sharing service needs an update to publish PDFs and images.");
    }
    throw new Error(method === "PUT" ? "The share link could not be published." : "The share link could not be turned off.");
  };
  await send(false);
  if (media) {
    await send(true);
  }
}

async function display(row: RunShareRow): Promise<ConversationShare> {
  if (row.revoking) return { state: "revoking", id: row.id };
  const preview = row.linkPreview ? { linkPreview: row.linkPreview } : {};
  if (row.envelope) return { state: "pending", id: row.id, revision: row.revision, ...preview };
  const url = new URL(`/s/${row.id}`, serviceOrigin(row.origin));
  const key = await getBackendRuntime().secretStorage.decryptString(row.key);
  if (!CONVERSATION_SHARE_TOKEN.test(key)) throw new Error("The share link could not be read.");
  // Revocation or source deletion may have won while storage was opening.
  const current = runShareRepo.byId(row.id);
  if (!current?.runId || current.revoking || current.expiresAt <= Date.now()) {
    throw new Error("This share link is no longer available.");
  }
  url.hash = key;
  return { state: "active", id: row.id, url: url.href, expiresAt: row.expiresAt, ...preview };
}

async function prepare(payload: CreateConversationSharePayload, hiddenProviderId?: string, readOutputs?: ReadShareOutputs): Promise<RunShareRow> {
  const selected = shareFileSelections(payload.files);
  const origin = serviceOrigin(process.env.MAINS_CHAT_SHARE_URL ?? DEFAULT_CONVERSATION_SHARE_URL);
  await publishingToken(origin, true);
  const snapshot = readShareSnapshot(payload.runId, hiddenProviderId);
  if (snapshot.revision !== payload.revision) throw new Error("The conversation changed. Review the current messages and try again.");
  const linkPreview = payload.previewTheme ? {
    theme: payload.previewTheme, ...(snapshot.publicTitle ? { title: snapshot.publicTitle } : {}),
  } : null;
  const key = randomBytes(32);
  const nonce = randomBytes(CONVERSATION_SHARE_NONCE_BYTES);
  const expiresAt = Date.now() + CONVERSATION_SHARE_LIFETIME_MS;
  let data = snapshot.data;
  let media: Buffer | undefined;
  if (selected.length) {
    if (!readOutputs) throw new Error("File sharing is unavailable.");
    const prepared = await readShareFiles({
      runId: payload.runId,
      shareId: payload.id,
      key,
      expiresAt,
      outputs: await readOutputs(payload.runId),
      selected,
      messageIndices: snapshot.messageIndices,
      byteBudget: CONVERSATION_SHARE_MAX_BYTES - data.byteLength,
    });
    media = prepared.media;
    data = Buffer.from(JSON.stringify({ ...snapshot.conversation, files: prepared.files }));
    if (data.byteLength > CONVERSATION_SHARE_MAX_BYTES) {
      throw new Error("The conversation and selected files are too large for one link.");
    }
  }
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(conversationShareBinding(payload.id, expiresAt));
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  const envelope: EncryptedConversationShare = {
    version: CONVERSATION_SHARE_VERSION, nonce: nonce.toString("base64url"), ciphertext: ciphertext.toString("base64url"), expiresAt,
    ...(media ? { media: { byteSize: media.length, sha256: createHash("sha256").update(media).digest("hex") } } : {}),
    ...(linkPreview ? { linkPreview } : {}),
  };
  const protectedKey = await getBackendRuntime().secretStorage.encryptString(key.toString("base64url"));
  const source = shareSource(payload.runId, hiddenProviderId);
  if (source.localOnly) throw new Error("This project is set to Local only.");
  const row = {
    id: payload.id, runId: payload.runId, origin, revision: payload.revision, key: protectedKey,
    envelope: JSON.stringify(envelope), linkPreview, expiresAt, revoking: false,
  };
  runShareRepo.insert(row, media);
  return row;
}

async function retire(row: RunShareRow, signal?: AbortSignal) {
  if (row.expiresAt > Date.now()) await request(row, "DELETE", signal);
  runShareRepo.remove(row.id);
}

function validateTarget(payload: ConversationShareTarget, hiddenProviderId?: string) {
  if (!payload || typeof payload.id !== "string" || payload.id.length !== 36 || !CONVERSATION_SHARE_ID.test(payload.id)) {
    throw new Error("Choose a share link.");
  }
  return shareSource(payload.runId, hiddenProviderId);
}

async function change<T>(runId: string, operation: () => Promise<T>): Promise<T> {
  if (pendingRuns.has(runId)) throw new Error("A change to this link is already in progress.");
  pendingRuns.add(runId);
  try {
    return await operation();
  } finally {
    pendingRuns.delete(runId);
  }
}

export const runShareService = {
  async read(runId: string, hiddenProviderId?: string, readOutputs?: ReadShareOutputs, includeMedia = false): Promise<ConversationShare> {
    shareSource(runId, hiddenProviderId);
    const row = runShareRepo.forRun(runId);
    if (row && row.expiresAt > Date.now()) return display(row);
    const { conversation, revision, publicTitle } = readShareSnapshot(runId, hiddenProviderId);
    const preview = {
      state: "preview" as const, id: randomUUID(), revision, conversation,
      linkPreview: { theme: DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME, ...(publicTitle ? { title: publicTitle } : {}) },
    };
    if (!readOutputs) return preview;
    const availableFiles = await listShareFiles(runId, await readOutputs(runId), includeMedia);
    if (shareSource(runId, hiddenProviderId).localOnly) throw new Error("This project is set to Local only.");
    const current = runShareRepo.forRun(runId);
    if (current && current.expiresAt > Date.now()) return display(current);
    return { ...preview, availableFiles };
  },
  async create(payload: CreateConversationSharePayload, hiddenProviderId?: string, readOutputs?: ReadShareOutputs): Promise<{ id: string }> {
    const source = validateTarget(payload, hiddenProviderId);
    if (source.localOnly) throw new Error("This project is set to Local only.");
    if (typeof payload.revision !== "string" || !/^[0-9a-f]{64}$/.test(payload.revision)) throw new Error("Review the conversation before sharing.");
    if (payload.previewTheme !== undefined && !isConversationSharePreviewTheme(payload.previewTheme)) {
      throw new Error("Choose a link preview background.");
    }
    return change(payload.runId, async () => {
      let row = runShareRepo.forRun(payload.runId);
      if (row?.id === payload.id) {
        if (row.revoking || row.expiresAt <= Date.now() || row.revision !== payload.revision) throw new Error("This share link is no longer available.");
        if (!row.envelope) return { id: row.id };
      } else {
        if (row && row.expiresAt > Date.now()) throw new Error("This conversation already has a share link. Reopen sharing to manage it.");
        if (runShareRepo.byId(payload.id)) throw new Error("This share link is no longer available.");
        if (row) runShareRepo.remove(row.id);
        row = await prepare(payload, hiddenProviderId, readOutputs);
      }
      await request(row, "PUT");
      shareSource(payload.runId, hiddenProviderId);
      runShareRepo.confirm(row.id);
      return { id: row.id };
    });
  },
  async revoke(payload: ConversationShareTarget, hiddenProviderId?: string): Promise<null> {
    validateTarget(payload, hiddenProviderId);
    return change(payload.runId, async () => {
      const row = runShareRepo.byId(payload.id);
      if (!row) return null;
      if (row.runId !== payload.runId) throw new Error("Share link not found in this conversation.");
      runShareRepo.markRevoking(row.id);
      await retire(row);
      return null;
    });
  },
};

let maintenance: { timer: ReturnType<typeof setInterval>; controller: AbortController; task?: Promise<void> } | undefined;

export function maintainConversationShares(): void {
  const state = maintenance;
  if (!state || state.task || state.controller.signal.aborted) return;
  state.task = (async () => {
    const rows = runShareRepo.retirements(Date.now());
    for (const row of rows) {
      if (state.controller.signal.aborted) break;
      const operation = () => retire(row, state.controller.signal);
      // Detached shares have no client-facing mutation path.
      await (row.runId ? change(row.runId, operation) : operation()).catch(() => {});
    }
  })().catch(() => console.warn("Could not check for retired conversation shares."))
    .finally(() => { state.task = undefined; });
}

export function startConversationShareMaintenance(): void {
  if (maintenance) return;
  const timer = setInterval(maintainConversationShares, 60_000);
  timer.unref();
  maintenance = { timer, controller: new AbortController() };
  maintainConversationShares();
}

export async function stopConversationShareMaintenance(): Promise<void> {
  const state = maintenance;
  if (!state) return;
  clearInterval(state.timer);
  state.controller.abort();
  await state.task;
  if (maintenance === state) maintenance = undefined;
}
