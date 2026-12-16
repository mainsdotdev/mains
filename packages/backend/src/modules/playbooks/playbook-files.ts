import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { isPlaybookFile, playbookFileType, PLAYBOOK_EDIT_LIMIT, PLAYBOOK_FILE_LIMIT, PLAYBOOK_MAX_STEPS, type PlaybookFile,
  type PlaybookStep, type PlaybookUpload } from "@mains/contracts/playbooks";
import type { FileAttachment } from "@mains/contracts/runs";
import { getBackendRuntime } from "../../runtime/backend-runtime";
import { getDb } from "../../db/client";
import { playbookFiles as files } from "../../db/schema";
import { ACCOUNT_ID } from "../account";
import { InvalidTaskInput } from "./playbook-data";
import { identifier } from "./playbooks.validation";

// Immutable originals belong to this backend. Versions and run snapshots only
// retain the file ID and display metadata, even when several Mates share a file.
export function uploadFile(input: PlaybookUpload): PlaybookFile {
  if (!input || typeof input.name !== "string" || !input.name.trim() || input.name.length > 255 ||
    /[\\/\0\r\n]/.test(input.name) || typeof input.data !== "string" || !input.data ||
    Object.keys(input).some(key => key !== "name" && key !== "data")) throw new Error("Invalid playbook file");
  const name = input.name.trim();
  const { kind } = playbookFileType(name);
  if (input.data.length > Math.ceil(PLAYBOOK_FILE_LIMIT / 3) * 4) throw new Error("Choose a file up to 20 MB");
  const bytes = Buffer.from(input.data, "base64");
  if (bytes.length > PLAYBOOK_FILE_LIMIT || bytes.toString("base64") !== input.data) throw new Error("Invalid playbook file");
  const fileId = randomUUID();
  getDb().insert(files).values({ id: fileId, accountId: ACCOUNT_ID, name, bytes }).run();
  return { kind, fileId, name, byteSize: bytes.length };
}

function ownedFile(fileId: string) {
  return and(eq(files.accountId, ACCOUNT_ID), eq(files.id, identifier(fileId)));
}

function original(fileId: string) {
  const row = getDb().select({ name: files.name, bytes: files.bytes }).from(files).where(ownedFile(fileId)).get();
  if (!row) throw new InvalidTaskInput("File unavailable. Replace the file on the playbook.");
  return row;
}

export async function readFile(fileId: string, thumbnail = false) {
  const { name, bytes } = original(fileId);
  const { mimeType, kind } = playbookFileType(name);
  if (thumbnail && kind === "image") {
    const preview = await getBackendRuntime().imagePreview?.resize(bytes, 256, true);
    if (preview) return { mimeType: preview.mime, data: preview.bytes.toString("base64") };
  }
  return { mimeType, data: bytes.toString("base64") };
}

export function checkFile(file: PlaybookFile) {
  const row = getDb().select({ name: files.name, byteSize: sql<number>`length(${files.bytes})` })
    .from(files).where(ownedFile(file.fileId)).get();
  if (!row || row.name !== file.name || row.byteSize !== file.byteSize || playbookFileType(row.name).kind !== file.kind) {
    throw new InvalidTaskInput("File unavailable or changed. Replace the file on the playbook.");
  }
}

export function mateAttachments(steps: PlaybookStep[], mateId: string): FileAttachment[] {
  return steps.flatMap(step => {
    if (!isPlaybookFile(step) || !step.links.some(edge => edge.to === mateId)) return [];
    const { name, fileId, kind } = step;
    return [{ name, type: kind, mimeType: playbookFileType(name).mimeType, data: original(fileId).bytes.toString("base64") }];
  });
}

export function fileIds(steps: PlaybookStep[]) {
  return steps.flatMap(step => isPlaybookFile(step) ? [step.fileId] : []);
}

export function historyFileIds(playbookId: string) {
  return getDb().all<{ id: string }>(sql`SELECT DISTINCT step.value ->> 'fileId' AS id
    FROM playbook_runs r, json_each(r.snapshot, '$.steps') step
    WHERE r.playbook_id = ${playbookId} AND step.value ->> 'fileId' IS NOT NULL`).map(row => row.id);
}

// A detached original can be the only copy left for undo or redo. A client
// can only retain files previously attached to this particular playbook.
const undoFiles = new Map<string, Set<string>>();

export function readUndoFileIds(ids: string[]) {
  if (!Array.isArray(ids) || ids.length > PLAYBOOK_EDIT_LIMIT * PLAYBOOK_MAX_STEPS) throw new Error("Invalid undo file list");
  return new Set(Array.from(ids, identifier));
}

export function retainUndoFiles(id: string, steps: PlaybookStep[], requested: Set<string>) {
  const previous = [...(undoFiles.get(id) ?? [])];
  const keep = new Set([...previous, ...fileIds(steps)].filter(file => requested.has(file)));
  if (keep.size) undoFiles.set(id, keep);
  else undoFiles.delete(id);
  return previous;
}

export function releaseUndoFiles(id: string) {
  const previous = undoFiles.get(id);
  if (!previous) return;
  undoFiles.delete(id);
  collectFiles([...previous]);
}

// Scope eager cleanup to removed cards. On startup also collect abandoned
// uploads, allowing time for a pending draft save on another client.
export function collectFiles(removed?: string[]) {
  if (removed?.length === 0) return;
  if (removed && undoFiles.size) {
    const retained = new Set(Array.from(undoFiles.values()).flatMap(ids => [...ids]));
    removed = removed.filter(id => !retained.has(id));
    if (!removed.length) return;
  }
  const candidates = removed
    ? sql`id IN (SELECT value FROM json_each(${JSON.stringify(removed)}))`
    : sql`created_at < unixepoch() - 86400`;
  getDb().run(sql`DELETE FROM playbook_files WHERE account_id = ${ACCOUNT_ID} AND ${candidates}
    AND id NOT IN (
      SELECT value ->> 'fileId' FROM playbooks, json_each(steps) WHERE value ->> 'fileId' IS NOT NULL
      UNION ALL SELECT value ->> 'fileId' FROM playbooks, json_each(scheduled, '$.steps') WHERE value ->> 'fileId' IS NOT NULL
      UNION ALL SELECT value ->> 'fileId' FROM playbook_runs, json_each(snapshot, '$.steps') WHERE value ->> 'fileId' IS NOT NULL
    )`);
}
