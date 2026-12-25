import { createHash, webcrypto } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CONVERSATION_SHARE_MEDIA_OVERHEAD,
  CONVERSATION_SHARE_NONCE_BYTES,
  conversationShareBinding,
  conversationShareMediaBinding,
  type ConversationShare,
  type EncryptedConversationShare,
  type SharedConversation,
} from "@mains/contracts/conversation-share";
import { OUTPUT_CHUNK_BYTES } from "@mains/contracts/run-outputs";
import { createRun, createRunArtifact } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import { runShareMedia, runShares, runs } from "../../db/schema";
import type { DatabaseInstance } from "../../db/types";
import { managedRunDir } from "./run-execution";
import { runShareService } from "./run-share.service";
import { runsService } from "./runs.service";

let db: DatabaseInstance;
let cleanup: () => void;
let userData: string;
vi.mock("../../db/client", () => ({ getDb: () => db }));
vi.mock("../../runtime/backend-runtime", () => ({
  getBackendRuntime: () => ({ getPath: () => userData, secretStorage: {
    isEncryptionAvailable: async () => true,
    encryptString: async (value: string) => Buffer.from(`test-only:${value}`),
    decryptString: async (value: Buffer) => value.toString().slice(10),
  } }),
}));

const runId = "share-test-conversation";
const origin = "http://127.0.0.1:8792";
function message(content: string, kind: string, metadata: Record<string, unknown> = {}) {
  return createRunArtifact(db, {
    runId, kind: kind as "report", content, metadata: JSON.stringify(metadata), path: "/private/metadata/path",
  });
}

function preview(share: ConversationShare) {
  if (share.state !== "preview") throw new Error("Expected the unpublished preview");
  return { ...share, payload: { runId, id: share.id, revision: share.revision } };
}

async function decryptSnapshot(body: string, link: URL) {
  const envelope: EncryptedConversationShare = JSON.parse(body);
  const key = await webcrypto.subtle.importKey("raw", Buffer.from(link.hash.slice(1), "base64url"), "AES-GCM", false, ["decrypt"]);
  const data = await webcrypto.subtle.decrypt({
    name: "AES-GCM", iv: Buffer.from(envelope.nonce, "base64url"),
    additionalData: conversationShareBinding(link.pathname.split("/").at(-1)!, envelope.expiresAt),
  }, key, Buffer.from(envelope.ciphertext, "base64url"));
  return JSON.parse(Buffer.from(data).toString());
}

beforeEach(() => {
  ({ db, cleanup } = createTestDb());
  vi.stubEnv("MAINS_CHAT_SHARE_URL", origin);
  createRun(db, { id: runId, title: "A local conversation" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("previews only saved dialogue and requires a fresh confirmation when the snapshot changes", async () => {
  message("A question [private file](/Users/me/secret.txt)", "user-prompt", { source: "user", attachments: [{ path: "ignore" }] });
  message("Private instructions", "user-prompt", { source: "system" });
  message("Internal prompt", "user-prompt", { assistantTaskInput: { messageId: "private" } });
  message("Tool results", "command_result");
  message("Thinking", "report", { source: "agent_thinking_streaming" });
  message("Child result", "report", { source: "agent_message", isFromSubagent: true });
  message("Older child result", "report", { source: "agent_message", agentId: "subagent" });
  message("Private reasoning", "report", { source: "agent_message", kind: "thinking" });
  message("A reply", "report", { source: "assistant.message" });
  const initial = preview(await runShareService.read(runId));
  expect(initial.conversation).toEqual({
    title: "A local conversation", version: 1,
    messages: [{ role: "user", text: "A question private file" }, { role: "assistant", text: "A reply" }],
  });
  message("New reply", "report", { source: "agent_message" });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(runShareService.create(initial.payload)).rejects.toThrow("The conversation changed");
  expect(fetch).not.toHaveBeenCalled();
});

it("retries the same encrypted publication without Bridge and turns off the confirmed viewing link", async () => {
  message("A question", "user-prompt");
  message("A reply", "report", { source: "agent_message" });
  const initial = preview(await runShareService.read(runId));
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("Reply lost"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockRejectedValueOnce(new Error("Relay unavailable"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await expect(runShareService.create(initial.payload)).rejects.toThrow("could not be reached");
  expect(await runShareService.read(runId)).toEqual({ state: "pending", id: initial.id, revision: initial.revision });
  message("A later message", "user-prompt");
  await expect(runShareService.create(initial.payload)).resolves.toEqual({ id: initial.id });
  expect(fetch.mock.calls[0]?.[1].body).toEqual(fetch.mock.calls[1]?.[1].body);

  const active = await runShareService.read(runId);
  if (active.state !== "active") throw new Error("Expected an active link");
  const link = new URL(active.url);
  expect(link.origin).toBe(origin);
  expect(link.pathname).toBe(`/s/${initial.id}`);
  const secret = link.hash.slice(1);
  const request = fetch.mock.calls[1]?.[1];
  expect(request.headers.Authorization).not.toContain(secret);
  expect(request.body).not.toContain("A question");
  expect(JSON.parse(request.body)).not.toHaveProperty("linkPreview");
  expect(await decryptSnapshot(request.body, link)).toEqual(initial.conversation);
  expect(db.select().from(runShares).get()?.envelope).toBeNull();

  await expect(runShareService.revoke(initial.payload)).rejects.toThrow("could not be reached");
  expect(await runShareService.read(runId)).toEqual({ state: "revoking", id: initial.id });
  await expect(runShareService.revoke(initial.payload)).resolves.toBeNull();
  expect(fetch.mock.calls[3]?.[1].method).toBe("DELETE");
  expect(preview(await runShareService.read(runId)).id).not.toBe(initial.id);
});

it("freezes opted-in preview metadata without publishing an untitled chat's prompt as its title", async () => {
  message("A private saved message", "user-prompt");
  const initial = preview(await runShareService.read(runId));
  expect(initial.linkPreview).toEqual({ theme: "aura", title: "A local conversation" });
  const fetch = vi.fn().mockRejectedValueOnce(new Error("Reply lost"));
  fetch.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));
  vi.stubGlobal("fetch", fetch);
  const request = { ...initial.payload, previewTheme: "daybreak" as const };
  await expect(runShareService.create(request)).rejects.toThrow("could not be reached");
  db.update(runs).set({ title: "Renamed" }).where(eq(runs.id, runId)).run();
  await runShareService.create(request);
  expect(fetch.mock.calls[0]?.[1].body).toEqual(fetch.mock.calls[1]?.[1].body);
  expect(JSON.parse(fetch.mock.calls[1]?.[1].body).linkPreview).toEqual({ theme: "daybreak", title: "A local conversation" });
  expect(await runShareService.read(runId)).toMatchObject({ state: "active", linkPreview: { title: "A local conversation" } });

  await runShareService.revoke(initial.payload);
  db.update(runs).set({ title: null, goal: "A private first prompt" }).where(eq(runs.id, runId)).run();
  const untitled = preview(await runShareService.read(runId));
  expect(untitled.conversation.title).toBe("A private first prompt");
  expect(untitled.linkPreview).toEqual({ theme: "aura" });
  await runShareService.create({ ...untitled.payload, previewTheme: "midnight" });
  expect(JSON.parse(fetch.mock.calls[3]?.[1].body).linkPreview).toEqual({ theme: "midnight" });
  expect(fetch.mock.calls[3]?.[1].body).not.toContain("A private first prompt");
});

it("publishes only reviewed, unchanged conversation outputs and freezes their text across a retry", async ({ onTestFinished }) => {
  userData = await mkdtemp(path.join(await realpath(tmpdir()), "mains-share-files-"));
  const root = userData;
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  db.update(runs).set({ status: "succeeded", mode: "work" }).where(eq(runs.id, runId)).run();
  const directory = managedRunDir(runId, "work");
  await mkdir(directory, { recursive: true });
  const guide = path.join(directory, "guide.md");
  const outside = path.join(root, "outside.md");
  await Promise.all([
    writeFile(guide, "# Original"),
    writeFile(path.join(directory, "notes.txt"), "An unselected document"),
    writeFile(path.join(directory, "handout.pdf"), "An unsupported document"),
    writeFile(outside, "A file outside the run directory"),
  ]);
  message("Plan a walk", "user-prompt");
  message(`See [the guide](guide.md), [notes](notes.txt), [handout](handout.pdf) and [outside](${outside}).`,
    "report", { source: "agent_message", messagePhase: "final_answer" });
  const readOutputs = runsService.getOutputArtifacts;
  expect(preview(await runShareService.read(runId)).availableFiles).toBeUndefined();
  const initial = preview(await runShareService.read(runId, undefined, readOutputs));
  expect(initial.availableFiles?.map((file) => file.name)).toEqual(["guide.md", "notes.txt"]);
  expect(JSON.stringify(initial)).not.toContain(root);
  const selection = initial.availableFiles![0];
  const fetch = vi.fn().mockRejectedValueOnce(new Error("Reply lost")).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  // Split the UTF-8 encoding of a character across the file reader's chunks.
  const text = "x".repeat(OUTPUT_CHUNK_BYTES - 1) + "İstanbul";
  await writeFile(guide, text);
  await expect(runShareService.create({ ...initial.payload, files: [selection] }, undefined, readOutputs))
    .rejects.toThrow("A selected file changed");
  expect(fetch).not.toHaveBeenCalled();

  const refreshed = preview(await runShareService.read(runId, undefined, readOutputs));
  const { artifactId, version } = refreshed.availableFiles![0];
  await expect(runShareService.create({ ...refreshed.payload, files: [{ artifactId, version }] }, undefined, readOutputs))
    .rejects.toThrow("could not be reached");
  await writeFile(guide, "# Edited later");
  await runShareService.create(refreshed.payload, undefined, readOutputs);
  const active = await runShareService.read(runId);
  if (active.state !== "active") throw new Error("Expected an active link");
  expect(fetch.mock.calls[1]?.[1].body).toBe(fetch.mock.calls[0]?.[1].body);
  expect(await decryptSnapshot(fetch.mock.calls[1]?.[1].body, new URL(active.url))).toEqual({
    ...refreshed.conversation,
    files: [{ name: "guide.md", format: "markdown", text, messageIndex: 1 }],
  });
});

it("keeps the revocation identity when the source conversation is deleted", async () => {
  message("A question", "user-prompt");
  const initial = preview(await runShareService.read(runId));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  await runShareService.create(initial.payload);
  db.delete(runs).where(eq(runs.id, runId)).run();
  expect(db.select().from(runShares).get()).toMatchObject({ id: initial.id, runId: null });
  await expect(runShareService.read(runId)).rejects.toThrow("Conversation not found");
});

it("retries a PDF and image publication from its encrypted copy", async ({ onTestFinished }) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "mains-share-media-"));
  userData = root;
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  db.update(runs).set({ status: "succeeded", mode: "work" }).where(eq(runs.id, runId)).run();
  const directory = managedRunDir(runId, "work");
  await mkdir(directory, { recursive: true });
  const originals = {
    "guide.pdf": Buffer.from("%PDF-1.7\n" + "x".repeat(300_000)),
    "map.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+c7ioAAAAASUVORK5CYII=", "base64"),
  };
  await Promise.all(Object.entries(originals).map(([name, bytes]) => writeFile(path.join(directory, name), bytes)));
  message("Plan the route", "user-prompt");
  message("The [guide](guide.pdf) and ![map](map.png).", "report", { source: "agent_message", messagePhase: "final_answer" });
  const readOutputs = runsService.getOutputArtifacts;
  expect(preview(await runShareService.read(runId, undefined, readOutputs)).availableFiles).toEqual([]);
  const share = preview(await runShareService.read(runId, undefined, readOutputs, true));
  expect(share.availableFiles?.map((file) => [file.name, file.format])).toEqual([["guide.pdf", "pdf"], ["map.png", "image"]]);
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockRejectedValueOnce(new Error("Upload acknowledgement lost"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await expect(runShareService.create({ ...share.payload, files: share.availableFiles }, undefined, readOutputs))
    .rejects.toThrow("could not be reached");
  expect(await runShareService.read(runId)).toMatchObject({ state: "pending", id: share.id });
  const staged = db.select().from(runShareMedia).get()!.ciphertext;
  expect(staged.includes(originals["guide.pdf"])).toBe(false);
  await writeFile(path.join(directory, "guide.pdf"), "Changed after the original publication attempt");
  await runShareService.create(share.payload, undefined, readOutputs);
  expect(fetch.mock.calls[2]?.[1].body).toBe(fetch.mock.calls[0]?.[1].body);
  expect(fetch.mock.calls[3]?.[0].pathname).toBe(`/v1/shares/${share.id}/media`);
  expect(Buffer.from(fetch.mock.calls[3]?.[1].body)).toEqual(staged);
  expect(db.select().from(runShareMedia).get()).toBeUndefined();

  const active = await runShareService.read(runId);
  if (active.state !== "active") throw new Error("Expected an active link");
  const link = new URL(active.url);
  const body = fetch.mock.calls[2]?.[1].body;
  const envelope = JSON.parse(body) as EncryptedConversationShare;
  expect(envelope.media).toEqual({ byteSize: staged.length, sha256: createHash("sha256").update(staged).digest("hex") });
  const snapshot: SharedConversation = await decryptSnapshot(body, link);
  const key = await webcrypto.subtle.importKey("raw", Buffer.from(link.hash.slice(1), "base64url"), "AES-GCM", false, ["decrypt"]);
  expect(snapshot.files?.map((file) => file.messageIndex)).toEqual([1, 1]);
  for (const file of snapshot.files ?? []) {
    if (file.format !== "image" && file.format !== "pdf") throw new Error("Expected a media file");
    const bytes = staged.subarray(file.offset, file.offset + file.byteSize + CONVERSATION_SHARE_MEDIA_OVERHEAD);
    const data = await webcrypto.subtle.decrypt({
      name: "AES-GCM", iv: bytes.subarray(0, CONVERSATION_SHARE_NONCE_BYTES),
      additionalData: conversationShareMediaBinding(share.id, active.expiresAt, file.offset),
    }, key, bytes.subarray(CONVERSATION_SHARE_NONCE_BYTES));
    expect(Buffer.from(data)).toEqual(originals[file.name as keyof typeof originals]);
  }
});
