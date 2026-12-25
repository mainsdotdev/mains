import { eq, isNull, lte, or, sql } from "drizzle-orm";
import { CONVERSATION_SHARE_MAX_BYTES, CONVERSATION_SHARE_MAX_MESSAGES } from "@mains/contracts/conversation-share";
import { getDb } from "../../db/client";
import { artifactHistoryTime, runShareCredentials, runShareMedia, runShares } from "../../db/schema";

export type RunShareRow = typeof runShares.$inferSelect;

/** The typed prompts and final replies of a chat, without tool, subagent or progress records. */
export const savedMessage = sql`
  content IS NOT NULL AND trim(content) <> ''
  AND (metadata IS NULL OR json_valid(metadata))
  AND coalesce(json_extract(metadata, '$.isFromSubagent'), 0) = 0
  AND json_extract(metadata, '$.agentId') IS NULL
  AND json_extract(metadata, '$.parentToolCallId') IS NULL
  AND json_extract(metadata, '$.parentToolUseId') IS NULL
  AND json_extract(metadata, '$.assistantTaskInput') IS NULL
  AND coalesce(json_extract(metadata, '$.kind'), '') NOT IN ('thinking', 'tool_progress')
  AND coalesce(json_extract(metadata, '$.streaming'), 0) = 0
  AND coalesce(json_extract(metadata, '$.working'), 0) = 0
  AND coalesce(json_extract(metadata, '$.viewed'), 0) = 0
  AND ((kind='user-prompt' AND coalesce(json_extract(metadata, '$.source'), '') IN ('', 'user'))
    OR (kind='report' AND json_extract(metadata, '$.source') IN ('agent_message', 'assistant.message', 'result.message')
      AND coalesce(json_extract(metadata, '$.messagePhase'), '') <> 'commentary'
      AND (coalesce(json_extract(metadata, '$.inputSource'), '') <> 'voice' OR json_extract(metadata, '$.voice') = 1)
      AND json_extract(metadata, '$.voiceWorkId') IS NULL))`;

export const runShareRepo = {
  source(runId: string) {
    return getDb().get<{ title: string | null; goal: string | null; providerId: string; ownerId: string; localOnly: number }>(sql`
      SELECT r.title, r.goal, r.provider_id AS providerId, r.owner_backend_id AS ownerId,
        EXISTS(SELECT 1 FROM workspaces w JOIN bridge_exclusions e
          ON e.table_name='projects' AND e.pk=w.project_id AND e.reason='manual'
          WHERE w.id=r.workspace_id) AS localOnly
      FROM runs r WHERE r.id=${runId}
    `);
  },
  messages(runId: string) {
    return getDb().all<{ id: number; kind: "user-prompt" | "report"; content: string | null; clientMessageId: string | null }>(sql`
      WITH candidates AS (
        SELECT id, ${artifactHistoryTime} AS time, length(CAST(content AS BLOB)) AS bytes
        FROM run_artifacts
        WHERE run_id=${runId} AND ${savedMessage}
        ORDER BY time, id
        LIMIT ${CONVERSATION_SHARE_MAX_MESSAGES + 1}
      )
      SELECT a.id, a.kind,
        CASE WHEN sum(c.bytes) OVER () <= ${CONVERSATION_SHARE_MAX_BYTES} THEN a.content ELSE NULL END AS content,
        substr(coalesce(json_extract(a.metadata, '$.clientUserMessageId'), json_extract(a.metadata, '$.clientPromptId')), 1, 256) AS clientMessageId
      FROM candidates c JOIN run_artifacts a ON a.id=c.id ORDER BY c.time, c.id
    `);
  },
  forRun(runId: string) {
    return getDb().select().from(runShares).where(eq(runShares.runId, runId)).get();
  },
  byId(id: string) {
    return getDb().select().from(runShares).where(eq(runShares.id, id)).get();
  },
  insert(row: typeof runShares.$inferInsert, media?: Buffer) {
    getDb().transaction((tx) => {
      tx.insert(runShares).values(row).run();
      if (media) tx.insert(runShareMedia).values({ shareId: row.id, ciphertext: media }).run();
    });
  },
  media(id: string) {
    return getDb().select({ ciphertext: runShareMedia.ciphertext }).from(runShareMedia)
      .where(eq(runShareMedia.shareId, id)).get()?.ciphertext;
  },
  confirm(id: string) {
    getDb().transaction((tx) => {
      tx.update(runShares).set({ envelope: null }).where(eq(runShares.id, id)).run();
      tx.delete(runShareMedia).where(eq(runShareMedia.shareId, id)).run();
    });
  },
  markRevoking(id: string) {
    getDb().transaction((tx) => {
      tx.update(runShares).set({ revoking: true, envelope: null }).where(eq(runShares.id, id)).run();
      tx.delete(runShareMedia).where(eq(runShareMedia.shareId, id)).run();
    });
  },
  remove(id: string) {
    getDb().delete(runShares).where(eq(runShares.id, id)).run();
  },
  retirements(now: number) {
    return getDb().select().from(runShares)
      .where(or(lte(runShares.expiresAt, now), isNull(runShares.runId), eq(runShares.revoking, true))).limit(12).all();
  },
  credential(origin: string) {
    return getDb().select().from(runShareCredentials).where(eq(runShareCredentials.origin, origin)).get()?.token;
  },
  saveCredential(origin: string, token: Buffer) {
    getDb().insert(runShareCredentials).values({ origin, token }).onConflictDoNothing().run();
  },
};
