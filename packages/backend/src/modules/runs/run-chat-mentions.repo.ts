import { sql } from "drizzle-orm";
import { CHAT_MENTION_SOURCE } from "@mains/contracts/chat-mentions";
import { getDb } from "../../db/client";
import { getLocalBackendId } from "../../db/backend-identity";
import { artifactHistoryTime } from "../../db/schema";
import { savedMessage } from "./run-share.repo";

export interface MentionedChatRow {
  id: string;
  title: string | null;
  goal: string | null;
  status: string;
  providerId: string;
  agent: string | null;
  context: string | null;
  updatedAt: number;
}

export interface ChatMessageRow {
  id: number;
  kind: "user-prompt" | "report";
  /** The first `maxChars + 1` characters, so a cut message is recognizable. */
  start: string;
  /** The tail of a message longer than `maxChars`, otherwise empty. */
  end: string;
}

const chat = sql`
  SELECT r.id, substr(r.title, 1, 400) AS title, substr(r.goal, 1, 400) AS goal, r.status,
    r.provider_id AS providerId, p.display_name AS agent,
    substr(coalesce(pr.name, w.name, c.name), 1, 160) AS context, r.updated_at * 1000 AS updatedAt
  FROM runs r
    LEFT JOIN providers p ON p.id = r.provider_id
    LEFT JOIN workspaces w ON w.id = r.workspace_id
    LEFT JOIN projects pr ON pr.id = w.project_id
    LEFT JOIN collections c ON c.id = r.collection_id`;

/** Mate chats stay with their Mate. A synced chat's owner holds its complete transcript. */
function mentionable(accountId: string) {
  return sql`r.account_id = ${accountId} AND r.assistant_id IS NULL AND r.owner_backend_id = ${getLocalBackendId()}`;
}

function contains(value: string): string {
  return `%${value.replace(/[!%_]/g, "!$&")}%`;
}

export const chatMentionsRepo = {
  find(runId: string, accountId: string) {
    return getDb().get<MentionedChatRow | undefined>(sql`${chat} WHERE r.id = ${runId} AND ${mentionable(accountId)}`);
  },

  /** Newest first, with the chats of the same project ahead of the others. */
  list(input: {
    accountId: string; query: string; runId: string | null; workspacePath: string | null; collectionId: string | null;
    hiddenProviderId?: string; limit: number;
  }) {
    const match = contains(input.query);
    return getDb().all<MentionedChatRow>(sql`
      WITH here AS (
        SELECT w.id AS workspaceId, w.project_id AS projectId, r.collection_id AS collectionId
        FROM runs r LEFT JOIN workspaces w ON w.id = r.workspace_id WHERE r.id = ${input.runId}
        UNION ALL
        SELECT id, project_id, NULL FROM workspaces WHERE account_id = ${input.accountId} AND root_path = ${input.workspacePath}
        UNION ALL
        SELECT NULL, NULL, ${input.collectionId}
      )
      ${chat}
      WHERE ${mentionable(input.accountId)} AND r.is_archived = 0
        AND (r.side_chat_parent_id IS NULL OR r.side_chat_parent_id = ${input.runId})
        AND (${input.runId} IS NULL OR r.id <> ${input.runId})
        AND (${input.hiddenProviderId ?? null} IS NULL OR r.provider_id <> ${input.hiddenProviderId ?? null})
        AND CASE WHEN trim(coalesce(r.title, '')) <> '' THEN r.title ELSE coalesce(r.goal, '') END LIKE ${match} ESCAPE '!'
      ORDER BY EXISTS (SELECT 1 FROM here
          WHERE here.workspaceId = w.id OR here.projectId = w.project_id OR here.collectionId = r.collection_id) DESC,
        r.updated_at DESC, r.id DESC
      LIMIT ${input.limit}
    `);
  },

  /** Newest first. `before` continues from the oldest message already read. */
  messages(runId: string, { before, limit, maxChars }: { before?: number; limit: number; maxChars: number }) {
    return getDb().all<ChatMessageRow>(sql`
      WITH candidates AS (
        SELECT id, kind, content, ${artifactHistoryTime} AS time FROM run_artifacts
        WHERE run_id = ${runId} AND ${savedMessage}
      )
      SELECT id, kind, substr(content, 1, ${maxChars + 1}) AS start,
        CASE WHEN length(content) > ${maxChars} THEN substr(content, ${-maxChars}) ELSE '' END AS "end"
      FROM candidates
      WHERE ${before ?? null} IS NULL OR (time, id) < (SELECT time, id FROM candidates WHERE id = ${before ?? null})
      ORDER BY time DESC, id DESC
      LIMIT ${limit}
    `);
  },

  firstPrompt(runId: string, maxChars: number) {
    return getDb().get<{ text: string } | undefined>(sql`
      SELECT substr(content, 1, ${maxChars + 1}) AS text FROM run_artifacts
      WHERE run_id = ${runId} AND kind = 'user-prompt' AND ${savedMessage} ORDER BY ${artifactHistoryTime}, id LIMIT 1
    `)?.text;
  },

  isMentioned(runId: string, chatId: string): boolean {
    return !!getDb().get(sql`
      SELECT 1 FROM run_context WHERE run_id = ${runId} AND json_valid(metadata)
        AND json_extract(metadata, '$.source') = ${CHAT_MENTION_SOURCE} AND json_extract(metadata, '$.runId') = ${chatId}
      LIMIT 1
    `);
  },
};
