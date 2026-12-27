import { getLocalBackendId } from "../../db/backend-identity";
import { ownedHere, ownershipOf } from "../bridge";
import { randomUUID } from "crypto";
import { eq, ne, desc, and, or, sql, asc, gt, gte, lt, lte, inArray, isNull, isNotNull, getTableColumns } from "drizzle-orm";
import { getDb } from "../../db/client";
import { safeJsonParse } from "../../db/utils";
import { normalizeAssistantAvatar } from "@mains/contracts/assistants";
import type { ReadRunHistoryContentPayload, ReadRunHistoryPayload, RunHistoryContentPage, RunHistoryCursor } from "@mains/contracts/runs";
import type { ChatSection, ChatSectionChatsPage, ChatSectionChatsQuery, ChatSectionCursor, ChatSectionIdentity, SetChatSectionInput } from "@mains/contracts/chat-sections";
import { historyAnchorLimit, historyEndAfter } from "@mains/contracts/run-history";
import { historyEntryTurn } from "@mains/contracts/run-progress";
import { readAsyncQuestions, type AsyncQuestionAnswer } from "@mains/contracts/async-questions";
import { PLAN_TOOL_NAMES } from "@mains/contracts/plan-decision";
import { mayReplaceTitle, rememberAutomaticTitle, type AutomaticTitleSource } from "./automatic-titles";
import { historyWindow, compareHistoryCursors as compareCursor, mobileHistoryLimits } from "./run-history";
import { CHAT_MENTION_SOURCE } from "@mains/contracts/chat-mentions";
import { WORKTREE_LOG_SOURCE, type WorktreeSummary } from "@mains/contracts/workspace-intake";
import { forkedChatMentions, forkHistory, forkMessageProviderId, restoreLegacyForkProviders, type ForkHistory } from "./run-fork";
import type { SQLWrapper, SQL } from "drizzle-orm";
import {
  artifactHistoryTime,
  assistants,
  toolHistoryTime,
  chatSections,
  runs,
  runSessionHistory,
  runContext,
  runArtifacts,
  runAttachments,
  runAttachmentRefs,
  toolCalls,
  runTurns,
  runTurnChanges,
  workspaces,
} from "../../db/schema";
import type {
  CreateRunPayload,
  UpdateRunPayload,
  RunResponse,
  ArchivedRunResponse,
  CreateRunContextPayload,
  RunContextResponse,
  CreateRunArtifactPayload,
  RunArtifactResponse,
  CreateToolCallPayload,
  UpdateToolCallPayload,
  ToolCallResponse,
  CreateRunTurnPayload,
  UpdateRunTurnPayload,
  RunTurnResponse,
  RunHistoryPage,
  RunTurnChangesSummary,
  RunTurnChangesDiffResponse,
  CreateRunTurnChangesPayload,
  TurnFileChange,
  RunExperienceOptions,
  WorkspaceRunListOptions,
} from "./runs.dto";

const CHAT_SECTION_PAGE_SIZE = 10;
const CHAT_SECTION_SEARCH_BATCH_SIZE = 50;
const chatSectionColumns = { id: chatSections.id, name: chatSections.name };

// A handoff stamps every earlier turn. One indexed lookup of the first turn
// lets single-provider chats skip the aggregate, even for long transcripts.
function chatColumns(hiddenProviderId?: string) {
  return {
    ...getTableColumns(runs),
    previousProviderIds: sql<string | null>`CASE WHEN (
      SELECT json_extract(metadata, '$.handoffProviderId') FROM run_turns
      WHERE run_id = runs.id ORDER BY turn_index LIMIT 1
    ) IS NOT NULL THEN (
      SELECT json_group_array(previous_id) FROM (
        SELECT json_extract(metadata, '$.handoffProviderId') AS previous_id
        FROM run_turns WHERE run_id = runs.id
        GROUP BY previous_id
        HAVING previous_id <> runs.provider_id
          ${hiddenProviderId ? sql`AND previous_id <> ${hiddenProviderId}` : sql``}
        ORDER BY max(turn_index)
      )
    ) END`,
  };
}

function sectionIdentity({ accountId, sectionId }: ChatSectionIdentity) {
  return and(eq(chatSections.accountId, accountId), eq(chatSections.id, sectionId));
}

function sectionChatScope(accountId: string, backendId: string) {
  return and(eq(runs.accountId, accountId), eq(runs.ownerBackendId, backendId),
    eq(runs.mode, "developer"), eq(runs.isArchived, false), isNull(runs.assistantId), isNull(runs.sideChatParentId),
    sql`exists (select 1 from ${workspaces} where ${workspaces.id} = ${runs.workspaceId}
      and ${workspaces.accountId} = ${accountId} and ${workspaces.ownerBackendId} = ${backendId}
      and ${workspaces.isArchived} = 0)`);
}

function sectionChatCursor(row: { id: string; updatedAt: Date }): ChatSectionCursor {
  return { id: row.id, updatedAt: row.updatedAt.getTime() };
}

function beforeSectionChat(cursor: ChatSectionCursor | null) {
  if (!cursor) return undefined;
  const updatedAt = new Date(cursor.updatedAt);
  return or(lt(runs.updatedAt, updatedAt), and(eq(runs.updatedAt, updatedAt), lt(runs.id, cursor.id)));
}

// ─────────────────────────────────────────────────────────────
// Runs Repository
// ─────────────────────────────────────────────────────────────
export const runsRepo = {
  /** Foreground history only. Bounds text in SQLite before it crosses into JS. */
  readHandoffContext(runId: string) {
    const db = getDb();
    return db.transaction(() => {
      const foreground = and(
        eq(runArtifacts.runId, runId),
        sql`coalesce(json_extract(${runArtifacts.metadata}, '$.isFromSubagent'), 0) = 0`,
        sql`coalesce(length(trim(${runArtifacts.content})), 0) > 0`,
        sql`coalesce(json_extract(${runArtifacts.metadata}, '$.source'), '') NOT IN
          ('codex_async_questions', 'assistant_assignment', 'assistant_welcome', 'html_app_edit_welcome')`,
      );
      const firstPrompt = db.select({ text: sql<string>`substr(${runArtifacts.content}, 1, 3601)` }).from(runArtifacts)
        .where(and(foreground, sql`${runArtifacts.kind} = 'user-prompt'`))
        .orderBy(asc(runArtifacts.id)).limit(1).get()?.text;
      const earlierHandoff = db.select({
        text: sql<string | null>`substr(${runContext.content}, 1, 5001)`,
        originalRequest: sql<string | null>`substr(json_extract(${runContext.metadata}, '$.originalRequest'), 1, 3601)`,
      })
        .from(runContext).where(and(eq(runContext.runId, runId), eq(runContext.kind, "note"),
          sql`json_extract(${runContext.metadata}, '$.source') = 'provider-handoff'`))
        .orderBy(asc(runContext.id)).limit(1).get();
      const recent = (kind: "user-prompt" | "report") => db.select({
        id: runArtifacts.id, timestamp: artifactHistoryTime,
        start: sql<string>`substr(${runArtifacts.content}, 1, 3201)`,
        end: sql<string>`CASE WHEN length(${runArtifacts.content}) > 3200 THEN substr(${runArtifacts.content}, -1600) ELSE '' END`,
      }).from(runArtifacts).where(and(foreground, sql`${runArtifacts.kind} = ${kind}`))
        .orderBy(desc(artifactHistoryTime), desc(runArtifacts.id)).limit(10).all()
        .map((row) => ({ ...row, kind }));
      const messages = [...recent("user-prompt"), ...recent("report")]
        .sort((a, b) => a.timestamp - b.timestamp || a.id - b.id);
      const references = db.select({ ref: sql<string>`substr(${runContext.ref}, 1, 241)` })
        .from(runContext).where(and(eq(runContext.runId, runId), eq(runContext.kind, "file"), isNotNull(runContext.ref)))
        .groupBy(runContext.ref).orderBy(sql`max(${runContext.id}) desc`).limit(10).all().map(({ ref }) => ref);
      const selections = db.select({
        ref: sql<string>`substr(${runContext.ref}, 1, 241)`,
        text: sql<string>`substr(${runContext.content}, 1, 901)`,
      }).from(runContext).where(and(eq(runContext.runId, runId), eq(runContext.kind, "selection"),
        isNotNull(runContext.ref), isNotNull(runContext.content),
        sql`json_extract(${runContext.metadata}, '$.source') IN ('editor', 'review')`))
        .orderBy(desc(runContext.id)).limit(4).all();
      const plan = db.select({
        text: sql<string>`substr(json_extract(${toolCalls.input}, '$.plan'), 1, 2801)`,
        status: sql<string>`coalesce(json_extract(${toolCalls.metadata}, '$.planStatus'), json_extract(${toolCalls.output}, '$.planStatus'), 'pending')`,
      }).from(toolCalls).where(and(eq(toolCalls.runId, runId), isNull(toolCalls.parentToolCallId),
        inArray(sql`lower(replace(replace(replace(${toolCalls.toolName}, '_', ''), '-', ''), ' ', ''))`, PLAN_TOOL_NAMES),
        sql`json_type(${toolCalls.input}, '$.plan') = 'text'`))
        .orderBy(desc(toolCalls.id)).limit(1).get();
      const commands = db.select({
        command: sql<string | null>`substr(coalesce(json_extract(${toolCalls.input}, '$.command'),
          json_extract(${toolCalls.input}, '$.cmd')), 1, 401)`,
        exitCode: sql<unknown>`coalesce(json_extract(${toolCalls.metadata}, '$.exitCode'),
          json_extract(${toolCalls.metadata}, '$.exit_code'), json_extract(${toolCalls.output}, '$.exitCode'),
          json_extract(${toolCalls.output}, '$.exit_code'))`,
        status: toolCalls.status,
        endedAt: toolCalls.endedAt,
      }).from(toolCalls)
        .where(and(eq(toolCalls.runId, runId), isNull(toolCalls.parentToolCallId),
          sql`lower(${toolCalls.toolName}) IN ('bash', 'shell', 'exec_command', 'functions.exec_command')`,
          inArray(toolCalls.status, ["done", "error", "canceled"])))
        .orderBy(desc(toolCalls.id)).limit(30).all();
      return { firstPrompt, earlierHandoff, messages, references, selections, plan, commands };
    });
  },

  findHistoryPage(request: ReadRunHistoryPayload): RunHistoryPage {
    const db = getDb();
    return db.transaction(() => {
      if (request.profile === "mobile") return findMobileHistoryPage(db, request);
      // Read only chronological keys for navigation, never historical bodies.
      const timeline = historyTimeline(request.runId);
      const first = db.get<RunHistoryCursor>(sql`SELECT * FROM (${timeline}) ORDER BY timestamp, source, id LIMIT 1`);
      const last = db.get<RunHistoryCursor>(sql`SELECT * FROM (${timeline}) ORDER BY timestamp DESC, source DESC, id DESC LIMIT 1`);
      const range = promptWindow(db, request, first);
      // Preserve the desktop payload's id order without making SQLite sort
      // full message bodies and tool outputs in a temporary B-tree.
      const artifacts = range.start ? db.select().from(runArtifacts).where(and(eq(runArtifacts.runId, request.runId),
        historyCut(artifactHistoryTime, "artifact", runArtifacts.id, range.start, false),
        range.end ? historyCut(artifactHistoryTime, "artifact", runArtifacts.id, range.end, true) : undefined))
        .all().sort((a, b) => a.id - b.id).map(mapArtifactRowToResponse) : [];
      const calls = range.start ? db.select({ ...getTableColumns(toolCalls),
        ...(request.deferToolOutput ? { output: sql<string | null>`CASE
          WHEN lower(${toolCalls.toolName}) IN ('read', 'bash', 'shell')
            AND ${toolCalls.status} IN ('done', 'error', 'canceled')
            AND length(${toolCalls.output}) > 16384
            AND json_type(CASE WHEN json_valid(${toolCalls.metadata}) THEN ${toolCalls.metadata} ELSE '{}' END, '$.mcpApp') IS NULL
          THEN json_object('type', 'mains/deferred-tool-output', 'chars', length(${toolCalls.output}),
            'preview', substr(${toolCalls.output}, 1, 2000)) ELSE ${toolCalls.output} END` } : {}),
      }).from(toolCalls).where(and(eq(toolCalls.runId, request.runId),
        historyCut(toolHistoryTime, "tool", toolCalls.id, range.start, false),
        range.end ? historyCut(toolHistoryTime, "tool", toolCalls.id, range.end, true) : undefined))
        .all().sort((a, b) => a.id - b.id) : [];
      restoreLegacyForkProviders(artifacts);
      const turns = range.start ? selectRunTurns(request.runId, range.start, range.end) : [];
      const firstTurn = turns[0];
      if (firstTurn?.turnIndex === 0 && this.hasForkHistory(request.runId)) {
        // The first local turn can be paged independently of the inherited messages.
        const predecessor = db.select({ metadata: runArtifacts.metadata }).from(runArtifacts)
          .where(and(eq(runArtifacts.runId, request.runId), sql`json_extract(${runArtifacts.metadata}, '$.forkHistory') = 1`,
            or(eq(runArtifacts.kind, "report"), sql`json_type(${runArtifacts.metadata}, '$.forkProviderId') = 'text'`)))
          .orderBy(desc(runArtifacts.id)).get();
        const providerId = forkMessageProviderId(safeJsonParse<Record<string, unknown>>(predecessor?.metadata));
        if (providerId) firstTurn.metadata = { ...firstTurn.metadata, forkPredecessorProviderId: providerId };
      }
      return {
        artifacts,
        toolCalls: calls.map(mapToolCallRowToResponse),
        turns,
        ...range,
        last: last ?? null,
        hasOlder: !!(first && range.start && compareCursor(first, range.start) < 0),
        hasNewer: !!(last && range.end && compareCursor(last, range.end) >= 0),
      };
    });
  },
  findHistoryContent(request: ReadRunHistoryContentPayload): RunHistoryContentPage | null {
    const offset = request.offset ?? 0;
    if (request.source === "turn-diff") {
      const row = getDb().select({
        text: sql<string>`substr(${runTurnChanges.diffText}, ${offset + 1}, 8192)`,
        totalChars: sql<number>`length(${runTurnChanges.diffText})`,
      }).from(runTurnChanges).where(and(eq(runTurnChanges.runId, request.runId), eq(runTurnChanges.turnId, request.id))).get();
      return row ? { ...row, offset, nextOffset: offset + 8192 < row.totalChars ? offset + 8192 : null } : null;
    }
    if (request.source === "plan") {
      const row = getDb().select({
        text: sql<string>`substr(${planBody}, ${offset + 1}, 8192)`,
        totalChars: sql<number>`length(${planBody})`,
      }).from(toolCalls).where(and(eq(toolCalls.runId, request.runId), eq(toolCalls.id, request.id),
        planTool, sql`${planBody} IS NOT NULL`)).get();
      return row ? { ...row, offset, nextOffset: offset + 8192 < row.totalChars ? offset + 8192 : null } : null;
    }
    const column = request.source === "artifact" ? runArtifacts.content
      : request.source === "tool-input" ? toolCalls.input : toolCalls.output;
    const table = request.source === "artifact" ? runArtifacts : toolCalls;
    const row = getDb().select({ text: sql<string>`coalesce(substr(${column}, ${offset + 1}, 8192), '')`,
      totalChars: sql<number>`coalesce(length(${column}), 0)` }).from(table)
      .where(and(eq(table.runId, request.runId), eq(table.id, request.id))).get();
    return row ? { ...row, offset, nextOffset: offset + 8192 < row.totalChars ? offset + 8192 : null } : null;
  },
  findToolOutput(runId: string, toolId: number): { output: unknown } | null {
    const row = getDb().select({ output: toolCalls.output }).from(toolCalls)
      .where(and(eq(toolCalls.runId, runId), eq(toolCalls.id, toolId))).get();
    return row ? { output: safeJsonParse(row.output) } : null;
  },
  // Originals have run-owned references, independent of transcript row deletion.
  listAttachments(runId: string) {
    return getDb().select({ attachment: runAttachments }).from(runAttachments)
      .innerJoin(runAttachmentRefs, eq(runAttachments.id, runAttachmentRefs.attachmentId))
      .where(eq(runAttachmentRefs.runId, runId)).all().map((row) => row.attachment);
  },

  listAttachmentPromptMetadata(runId: string) {
    const db = getDb();
    const ids = db.select({ id: runAttachmentRefs.attachmentId }).from(runAttachmentRefs)
      .where(eq(runAttachmentRefs.runId, runId));
    // Include the original conversation for references inherited by a fork.
    const owners = db.select({ id: runAttachmentRefs.runId }).from(runAttachmentRefs)
      .where(inArray(runAttachmentRefs.attachmentId, ids));
    return db.select({ metadata: runArtifacts.metadata }).from(runArtifacts)
      .where(and(sql`${runArtifacts.kind} = 'user-prompt'`, inArray(runArtifacts.runId, owners)))
      .all().map((row) => safeJsonParse<Record<string, unknown>>(row.metadata));
  },

  findAttachment(runId: string, attachmentId: string) {
    return getDb().select({ attachment: runAttachments }).from(runAttachments)
      .innerJoin(runAttachmentRefs, eq(runAttachments.id, runAttachmentRefs.attachmentId))
      .where(and(eq(runAttachmentRefs.runId, runId), eq(runAttachments.id, attachmentId)))
      .get()?.attachment ?? null;
  },

  findAttachmentForInput(runId: string, inputKey: string, ordinal: number) {
    return getDb().select({ attachment: runAttachments }).from(runAttachments)
      .innerJoin(runAttachmentRefs, eq(runAttachments.id, runAttachmentRefs.attachmentId))
      .where(and(eq(runAttachmentRefs.runId, runId), eq(runAttachmentRefs.inputKey, inputKey), eq(runAttachmentRefs.ordinal, ordinal)))
      .get()?.attachment ?? null;
  },

  findStoredAttachment(id: string) {
    return getDb().select().from(runAttachments).where(eq(runAttachments.id, id)).get() ?? null;
  },

  findReferencedAttachment(id: string) {
    return getDb().select({ attachment: runAttachments }).from(runAttachments)
      .innerJoin(runAttachmentRefs, eq(runAttachments.id, runAttachmentRefs.attachmentId))
      .where(eq(runAttachments.id, id)).get()?.attachment ?? null;
  },

  retainAttachment(runId: string, inputKey: string, ordinal: number, attachment: typeof runAttachments.$inferInsert) {
    getDb().transaction((tx) => {
      tx.insert(runAttachments).values(attachment).onConflictDoNothing().run();
      tx.insert(runAttachmentRefs).values({ runId, attachmentId: attachment.id, inputKey, ordinal }).onConflictDoNothing().run();
    });
  },

  readForkHistory(source: Pick<RunResponse, "id" | "providerId">, turns: RunTurnResponse[], lastTurnId?: string, lastMessageArtifactId?: number) {
    const rows = getDb().select({
      id: runArtifacts.id,
      kind: runArtifacts.kind, content: runArtifacts.content, contentHash: runArtifacts.contentHash,
      createdAt: runArtifacts.createdAt, metadata: runArtifacts.metadata,
    }).from(runArtifacts).where(and(eq(runArtifacts.runId, source.id),
      lastMessageArtifactId === undefined ? undefined : lte(runArtifacts.id, lastMessageArtifactId),
      sql`${runArtifacts.kind} IN ('user-prompt', 'report')`)).orderBy(asc(runArtifacts.id)).all();
    return forkHistory(rows.map((row) => ({ ...row, metadata: safeJsonParse<Record<string, unknown>>(row.metadata) })),
      turns, source.providerId, lastTurnId, lastMessageArtifactId);
  },

  hasForkHistory(runId: string): boolean {
    // The immutable prefix is inserted with the run. Inspect one row even
    // when an existing conversation has thousands of later artifacts.
    const first = getDb().select({ inherited: sql<number>`CASE WHEN json_valid(${runArtifacts.metadata})
      THEN json_extract(${runArtifacts.metadata}, '$.forkHistory') END` })
      .from(runArtifacts).where(eq(runArtifacts.runId, runId)).orderBy(asc(runArtifacts.id)).limit(1).get();
    return first?.inherited === 1;
  },

  inheritAttachmentRefs(sourceRunId: string, runId: string, allowed?: Set<string>) {
    getDb().transaction((tx) => {
      if (!tx.select({ id: runs.id }).from(runs).where(eq(runs.id, sourceRunId)).get()) throw new Error("Source run not found");
      const refs = tx.select().from(runAttachmentRefs).where(eq(runAttachmentRefs.runId, sourceRunId)).all();
      for (const { attachmentId } of refs) {
        if (allowed && !allowed.has(attachmentId)) continue;
        tx.insert(runAttachmentRefs).values({ runId, attachmentId, inputKey: `fork:${sourceRunId}:${attachmentId}`, ordinal: 0 }).onConflictDoNothing().run();
      }
    });
  },

  listUnreferencedAttachments() {
    return getDb().select().from(runAttachments)
      .where(sql`NOT EXISTS (SELECT 1 FROM run_attachment_refs WHERE attachment_id = ${runAttachments.id})`).limit(100).all();
  },

  claimUnreferencedAttachment(id: string) {
    return getDb().delete(runAttachments).where(and(eq(runAttachments.id, id),
      sql`NOT EXISTS (SELECT 1 FROM run_attachment_refs WHERE attachment_id = ${runAttachments.id})`))
      .returning().get() ?? null;
  },

  // ─────────────────────────────────────────────────────────────
  // Run Operations
  // ─────────────────────────────────────────────────────────────
  async findAllRuns(limit = 100, includeArchived = false, hiddenProviderId?: string): Promise<RunResponse[]> {
    const rows = await getDb().select(chatColumns(hiddenProviderId)).from(runs).where(and(
      isNull(runs.sideChatParentId), includeArchived ? undefined : eq(runs.isArchived, false),
      hiddenProviderId ? ne(runs.providerId, hiddenProviderId) : undefined,
    )).orderBy(desc(runs.createdAt)).limit(limit);
    return rows.map(mapRunRowToResponse);
  },

  async findArchivedRuns(hiddenProviderId?: string): Promise<Omit<ArchivedRunResponse, "workspace" | "collection">[]> {
    const rows = await getDb()
      .select({
        run: chatColumns(hiddenProviderId),
        assistant: { id: assistants.id, name: assistants.name, avatar: assistants.avatar },
      })
      .from(runs)
      .leftJoin(assistants, and(eq(assistants.id, runs.assistantId), eq(assistants.accountId, runs.accountId)))
      .where(and(eq(runs.isArchived, true), isNull(runs.sideChatParentId), hiddenProviderId ? ne(runs.providerId, hiddenProviderId) : undefined))
      .orderBy(desc(runs.updatedAt));
    return rows.map(({ run, assistant }) => ({
      ...mapRunRowToResponse(run),
      assistant: assistant ? { ...assistant, avatar: normalizeAssistantAvatar(safeJsonParse(assistant.avatar)) } : null,
    }));
  },

  visibleRunIds(ids: string[], hiddenProviderId: string): Set<string> {
    const visible = getDb().select({ id: runs.id }).from(runs).where(and(
      inArray(runs.id, ids), ne(runs.providerId, hiddenProviderId),
    )).all();
    return new Set(visible.map(row => row.id));
  },

  async findPinnedChats(accountId: string, limit: number, includeCode = false, hiddenProviderId?: string): Promise<RunResponse[]> {
    const db = getDb();
    const rows = await db.select(chatColumns(hiddenProviderId)).from(runs).where(and(
      eq(runs.accountId, accountId),
      eq(runs.isArchived, false),
      isNull(runs.assistantId),
      or(inArray(runs.mode, ["work", "chat"]), includeCode ? sectionChatScope(accountId, getLocalBackendId(db)) : undefined),
      hiddenProviderId ? ne(runs.providerId, hiddenProviderId) : undefined,
      isNotNull(runs.pinnedAt),
    )).orderBy(desc(runs.pinnedAt), desc(runs.updatedAt), desc(runs.id)).limit(limit);
    return rows.map(mapRunRowToResponse);
  },

  listChatSections(accountId: string): ChatSection[] {
    return getDb().select(chatSectionColumns).from(chatSections).where(eq(chatSections.accountId, accountId))
      .orderBy(asc(chatSections.createdAt), asc(chatSections.id)).all();
  },

  // A Code project combines local checkouts, worktrees and matching Bridge replicas.
  // Pins and section membership are local to the owning computer.
  listCodeProjectChats(accountId: string, workspaceIds: string[], cursor: ChatSectionCursor | null, hiddenProviderId?: string): ChatSectionChatsPage<RunResponse> {
    const db = getDb();
    const active = db.select({ id: workspaces.id }).from(workspaces).where(and(
      eq(workspaces.accountId, accountId), eq(workspaces.isArchived, false), inArray(workspaces.id, workspaceIds),
    ));
    const rows = db.select(chatColumns(hiddenProviderId)).from(runs).where(and(
      eq(runs.accountId, accountId), eq(runs.mode, "developer"), eq(runs.isArchived, false),
      isNull(runs.assistantId), isNull(runs.sideChatParentId), inArray(runs.workspaceId, active),
      or(ne(runs.ownerBackendId, getLocalBackendId(db)), and(isNull(runs.pinnedAt), isNull(runs.chatSectionId))),
      hiddenProviderId ? ne(runs.providerId, hiddenProviderId) : undefined, beforeSectionChat(cursor),
    )).orderBy(desc(runs.updatedAt), desc(runs.id)).limit(CHAT_SECTION_PAGE_SIZE + 1).all();
    return {
      chats: rows.slice(0, CHAT_SECTION_PAGE_SIZE).map(mapRunRowToResponse),
      nextCursor: rows.length > CHAT_SECTION_PAGE_SIZE ? sectionChatCursor(rows[CHAT_SECTION_PAGE_SIZE - 1]) : null,
    };
  },

  listChatSectionChats(options: ChatSectionChatsQuery, cursor: ChatSectionCursor | null, hiddenProviderId?: string): ChatSectionChatsPage<RunResponse> {
    const db = getDb();
    const scope = and(sectionChatScope(options.accountId, getLocalBackendId(db)),
      eq(runs.chatSectionId, options.sectionId), isNull(runs.pinnedAt),
      options.providerId !== undefined ? eq(runs.providerId, options.providerId) : undefined,
      hiddenProviderId ? ne(runs.providerId, hiddenProviderId) : undefined);
    const query = options.search?.trim().toLocaleLowerCase();
    const matchingWorkspaces = new Set(options.matchingWorkspaceIds);
    const batchSize = query ? CHAT_SECTION_SEARCH_BATCH_SIZE : CHAT_SECTION_PAGE_SIZE + 1;
    const matches: (typeof runs.$inferSelect)[] = [];
    let after = cursor;
    // Walk a bounded batch at a time so search can find older chats and use the
    // same Unicode case folding as the desktop sidebar.
    while (matches.length <= CHAT_SECTION_PAGE_SIZE) {
      const rows = db.select(chatColumns(hiddenProviderId)).from(runs).where(and(scope, beforeSectionChat(after)))
        .orderBy(desc(runs.updatedAt), desc(runs.id)).limit(batchSize).all();
      matches.push(...rows.filter((row) => !query || matchingWorkspaces.has(row.workspaceId ?? "") ||
        row.title?.toLocaleLowerCase().includes(query) || row.goal?.toLocaleLowerCase().includes(query)));
      if (rows.length < batchSize) break;
      after = sectionChatCursor(rows[rows.length - 1]);
    }
    const page = matches.slice(0, CHAT_SECTION_PAGE_SIZE);
    return {
      chats: page.map(mapRunRowToResponse),
      nextCursor: matches.length > CHAT_SECTION_PAGE_SIZE ? sectionChatCursor(page[page.length - 1]) : null,
    };
  },

  createChatSection(data: typeof chatSections.$inferInsert, runId: string): ChatSection {
    const db = getDb();
    const backendId = getLocalBackendId(db);
    return db.transaction((tx) => {
      const section = tx.insert(chatSections).values(data).onConflictDoNothing().returning(chatSectionColumns).get();
      if (!section) throw new Error("A section already has this name");
      const attached = tx.update(runs).set({ chatSectionId: section.id })
        .where(and(eq(runs.id, runId), sectionChatScope(data.accountId, backendId))).returning({ id: runs.id }).get();
      if (!attached) throw new Error("This chat is unavailable for sections");
      return section;
    });
  },

  renameChatSection(identity: ChatSectionIdentity, name: string, normalizedName: string): ChatSection {
    return getDb().transaction((tx) => {
      const existing = tx.select({ id: chatSections.id }).from(chatSections).where(and(
        eq(chatSections.accountId, identity.accountId), eq(chatSections.normalizedName, normalizedName),
      )).get();
      if (existing && existing.id !== identity.sectionId) throw new Error("A section already has this name");
      const section = tx.update(chatSections).set({ name, normalizedName }).where(sectionIdentity(identity))
        .returning(chatSectionColumns).get();
      if (!section) throw new Error("Section not found");
      return section;
    });
  },

  deleteChatSection(identity: ChatSectionIdentity): void {
    const result = getDb().delete(chatSections).where(sectionIdentity(identity)).run();
    if (!result.changes) throw new Error("Section not found");
  },

  setChatSection({ accountId, runId, sectionId }: SetChatSectionInput): void {
    const db = getDb();
    const backendId = getLocalBackendId(db);
    db.transaction((tx) => {
      if (sectionId && !tx.select(chatSectionColumns).from(chatSections).where(sectionIdentity({ accountId, sectionId })).get()) {
        throw new Error("Section not found");
      }
      const attached = tx.update(runs).set({ chatSectionId: sectionId })
        .where(and(eq(runs.id, runId), sectionChatScope(accountId, backendId))).returning({ id: runs.id }).get();
      if (!attached) throw new Error("This chat is unavailable for sections");
    });
  },

  /**
   * The chat sidebar's list: newest-touched non-archived runs of one
   * mode, across providers unless scoped by the caller.
   *
   * Pinned first — SQLite sorts NULLs last under DESC, so the ordering falls
   * out of the column itself. It also keeps a pinned chat inside the `limit`
   * window: pinning is a promise that the chat stays reachable, and one that
   * had gone quiet enough to fall past the cut would otherwise vanish from the
   * group the user pinned it into.
   */
  async findRecentRunsByExperience(
    options: RunExperienceOptions,
    hiddenProviderId?: string,
  ): Promise<RunResponse[]> {
    const db = getDb();
    const rows = await db
      .select(chatColumns(hiddenProviderId))
      .from(runs)
      .where(
        and(
          options.providerId !== undefined ? eq(runs.providerId, options.providerId) : undefined,
          hiddenProviderId ? ne(runs.providerId, hiddenProviderId) : undefined,
          eq(runs.accountId, options.accountId),
          eq(runs.mode, options.mode),
          eq(runs.isArchived, false),
          isNull(runs.assistantId),
          options.sideChatParentId ? eq(runs.sideChatParentId, options.sideChatParentId) : isNull(runs.sideChatParentId),
          options.spaceId ? eq(runs.spaceId, options.spaceId) : undefined,
          options.atlasPageId
            ? sql`json_extract(${runs.configSnapshot}, '$.atlasPageId') = ${options.atlasPageId}`
            : undefined,
        ),
      )
      .orderBy(...(options.atlasPageId
        ? [desc(runs.updatedAt), desc(runs.createdAt), desc(runs.id)]
        : [desc(runs.pinnedAt), desc(runs.updatedAt), desc(runs.id)]))
      .limit(options.limit ?? (options.sideChatParentId ? -1 : 50));
    return rows.map(mapRunRowToResponse);
  },

  /**
   * Every unfinished run, oldest first — the order the background-runs dock
   * stacks them in, so a card never jumps position while another run starts.
   */
  async findPendingRuns(hiddenProviderId?: string): Promise<RunResponse[]> {
    const db = getDb();
    const rows = await db
      .select(chatColumns(hiddenProviderId))
      .from(runs)
      .where(
        and(
          ownedHere(runs.ownerBackendId), isNull(runs.sideChatParentId),
          inArray(runs.status, ["queued", "running"]),
          eq(runs.isArchived, false),
        ),
      )
      .orderBy(asc(runs.createdAt));
    return rows.map(mapRunRowToResponse);
  },

  async findRunById(id: string, hiddenProviderId?: string): Promise<RunResponse | null> {
    const db = getDb();
    const rows = await db
      .select(chatColumns(hiddenProviderId))
      .from(runs)
      .where(eq(runs.id, id))
      .limit(1);
    return rows[0] ? mapRunRowToResponse(rows[0]) : null;
  },

  async findRunsByAccount(accountId: string, limit = 100, includeArchived = false): Promise<RunResponse[]> {
    const db = getDb();
    const condition = includeArchived
      ? eq(runs.accountId, accountId)
      : and(eq(runs.accountId, accountId), eq(runs.isArchived, false));
    const rows = await db
      .select()
      .from(runs)
      .where(and(condition, isNull(runs.sideChatParentId)))
      .orderBy(desc(runs.createdAt))
      .limit(limit);
    return rows.map(mapRunRowToResponse);
  },

  async findRunsByWorkspace(
    workspaceId: string,
    options: WorkspaceRunListOptions & { includeArchived?: boolean } = {},
    hiddenProviderId?: string,
  ): Promise<RunResponse[]> {
    const db = getDb();
    // Assistant execution may use this repo, while its conversation stays in the assistant surface.
    const conditions = [eq(runs.workspaceId, workspaceId), isNull(runs.assistantId), isNull(runs.sideChatParentId)];
    if (!options.includeArchived) conditions.push(eq(runs.isArchived, false));
    if (options.providerId) conditions.push(eq(runs.providerId, options.providerId));
    if (hiddenProviderId) conditions.push(ne(runs.providerId, hiddenProviderId));
    if (options.mode) conditions.push(eq(runs.mode, options.mode));
    const scope = and(...conditions);
    const limit = options.limit ?? 100;
    const newestFirst = desc(runs.createdAt);
    const query = db.select(chatColumns(hiddenProviderId)).from(runs);
    const rows = options.includePinned
      ? await query.where(and(scope, or(
        and(ownedHere(runs.ownerBackendId), isNotNull(runs.pinnedAt)),
        inArray(runs.id, db.select({ id: runs.id }).from(runs).where(scope).orderBy(newestFirst).limit(limit)),
      ))).orderBy(newestFirst)
      : await query.where(scope).orderBy(newestFirst).limit(limit);
    return rows.map(mapRunRowToResponse);
  },

  sideChats(parentId: string): RunResponse[] {
    return getDb().select().from(runs).where(eq(runs.sideChatParentId, parentId)).all().map(mapRunRowToResponse);
  },

  async findRunIdsByWorkspaceId(workspaceId: string, parentsOnly = false): Promise<string[]> {
    const rows = await getDb()
      .select({ id: runs.id })
      .from(runs)
      .where(and(ownedHere(runs.ownerBackendId), eq(runs.workspaceId, workspaceId), parentsOnly ? isNull(runs.sideChatParentId) : undefined));
    return rows.map((row) => row.id);
  },

  async findRunIdsByAssistant(accountId: string, assistantId: string): Promise<string[]> {
    const rows = await getDb().select({ id: runs.id }).from(runs)
      .where(and(eq(runs.accountId, accountId), eq(runs.assistantId, assistantId), ownedHere(runs.ownerBackendId)));
    return rows.map(row => row.id);
  },

  async findRunsByStatus(
    accountId: string,
    status: "queued" | "running" | "succeeded" | "failed" | "canceled"
  ): Promise<RunResponse[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(runs)
      .where(and(eq(runs.accountId, accountId), eq(runs.status, status)))
      .orderBy(desc(runs.createdAt));
    return rows.map(mapRunRowToResponse);
  },

  async findOwnedRunsByStatus(
    accountId: string,
    status: "queued" | "running" | "succeeded" | "failed" | "canceled"
  ): Promise<RunResponse[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(runs)
      .where(and(ownedHere(runs.ownerBackendId), eq(runs.accountId, accountId), eq(runs.status, status)))
      .orderBy(desc(runs.createdAt));
    return rows.map(mapRunRowToResponse);
  },

  async insertRun(payload: CreateRunPayload, initial?: { content: string; source: string } |
    { sourceRunId: string; sessionId: string | null; history: ForkHistory }): Promise<string> {
    const db = getDb();
    const row = {
      ownerBackendId: getLocalBackendId(db),
      id: payload.id,
      assistantId: payload.assistantId,
      sideChatParentId: payload.sideChatParentId,
      accountId: payload.accountId,
      workspaceId: payload.workspaceId,
      collectionId: payload.collectionId,
      spaceId: payload.spaceId,
      providerId: payload.providerId,
      mode: payload.mode,
      model: payload.model,
      title: payload.title,
      goal: payload.goal,
      status: payload.status ?? "queued",
      systemPrompt: payload.systemPrompt,
      configSnapshot: payload.configSnapshot ? JSON.stringify(payload.configSnapshot) : null,
      toolPolicySnapshot: payload.toolPolicySnapshot
        ? JSON.stringify(payload.toolPolicySnapshot)
        : null,
    };
    if (payload.sideChatParentId) {
      // The parent may have been archived during async provider preparation.
      // Check it and insert on the same synchronous SQLite turn.
      db.transaction((tx) => {
        const parent = tx.select({ id: runs.id }).from(runs).where(and(
          eq(runs.id, payload.sideChatParentId!), eq(runs.accountId, payload.accountId),
          eq(runs.workspaceId, payload.workspaceId!), eq(runs.isArchived, false),
          isNull(runs.sideChatParentId), ownedHere(runs.ownerBackendId),
        )).get();
        if (!parent) throw new Error("The original conversation is no longer available.");
        tx.insert(runs).values(row).run();
      });
    } else if (initial && "history" in initial) {
      db.transaction((tx) => {
        tx.insert(runs).values({ ...row, sessionId: initial.sessionId }).run();
        for (const message of initial.history.messages) {
          tx.insert(runArtifacts).values({
            runId: payload.id, kind: message.kind as RunArtifactResponse["kind"],
            content: message.content, contentHash: message.contentHash,
            createdAt: message.createdAt, metadata: JSON.stringify(message.metadata),
          }).run();
        }
        for (const mention of forkedChatMentions(initial.history.messages)) {
          tx.insert(runContext).values({ runId: payload.id, kind: "note", ref: mention.title,
            metadata: JSON.stringify({ source: CHAT_MENTION_SOURCE, ...mention }) }).run();
        }
        this.inheritAttachmentRefs(initial.sourceRunId, payload.id, initial.history.attachmentIds);
      });
    } else if (initial) {
      db.transaction((tx) => {
        tx.insert(runs).values(row).run();
        tx.insert(runArtifacts).values({
          runId: payload.id,
          kind: "report",
          content: initial.content,
          metadata: JSON.stringify({ source: initial.source }),
        }).run();
      });
    } else {
      await db.insert(runs).values(row);
    }
    return payload.id;
  },

  /** Keep the run and all transcript rows. Only a settled, locally owned run
   * can change providers, and the old native session belongs to its old driver. */
  handoffInPlace(run: RunResponse, target: {
    providerId: string; spaceId: string; model: string; configSnapshot: Record<string, unknown>;
  }, hiddenProviderId?: string): RunResponse | null {
    return getDb().transaction((tx) => {
      const updated = tx.update(runs).set({
        ...target, configSnapshot: JSON.stringify(target.configSnapshot), sessionId: null,
      }).where(and(eq(runs.id, run.id), ownedHere(runs.ownerBackendId), eq(runs.accountId, run.accountId),
        eq(runs.providerId, run.providerId), sql`${runs.sessionId} IS ${run.sessionId}`,
        eq(runs.status, run.status), isNull(runs.assistantId),
        eq(runs.isArchived, false))).run();
      if (!updated.changes) return null;
      // A switch can happen before the previous provider ever acquired a session.
      // Keep real identities even for idle forks with no turns to annotate.
      if (run.sessionId?.trim()) {
        tx.insert(runSessionHistory).values({
          runId: run.id, providerId: run.providerId, sessionId: run.sessionId, handedOffAt: new Date(),
        }).onConflictDoNothing().run();
      }
      // Usage belongs to the provider that performed the turn. Freeze that
      // fallback before the dashboard starts seeing the new run provider.
      tx.update(runTurns).set({
        metadata: sql`json_set(coalesce(${runTurns.metadata}, '{}'), '$.handoffProviderId', ${run.providerId})`,
      }).where(and(eq(runTurns.runId, run.id),
        sql`json_extract(${runTurns.metadata}, '$.handoffProviderId') IS NULL`)).run();
      tx.update(toolCalls).set({ providerId: run.providerId })
        .where(and(eq(toolCalls.runId, run.id), isNull(toolCalls.providerId))).run();
      const row = tx.select(chatColumns(hiddenProviderId)).from(runs).where(eq(runs.id, run.id)).get();
      return row ? mapRunRowToResponse(row) : null;
    });
  },

  async updateRun(id: string, payload: UpdateRunPayload, options: { preserveConversationSettings?: boolean; automaticTitle?: AutomaticTitleSource } = {}): Promise<RunResponse | null> {
    const db = getDb();
    const titleSource = options.automaticTitle;
    if (titleSource) {
      const current = db.select({ title: runs.title, goal: runs.goal }).from(runs).where(eq(runs.id, id)).get();
      if (!current || !mayReplaceTitle(id, current, titleSource)) return this.findRunById(id);
    }
    // Remembering a composer preference is not new transcript activity.
    const settingsOnly = payload.conversationSettings !== undefined && Object.keys(payload).every((key) => key === "conversationSettings");
    const updateData: Record<string, unknown> = settingsOnly ? {} : { updatedAt: sql`(unixepoch())` };

    if (payload.title !== undefined) updateData.title = payload.title;
    if (payload.goal !== undefined) updateData.goal = payload.goal;
    if (payload.status !== undefined) updateData.status = payload.status;
    if (payload.model !== undefined) updateData.model = payload.model;
    if (payload.systemPrompt !== undefined) updateData.systemPrompt = payload.systemPrompt;
    if (payload.configSnapshot !== undefined) {
      updateData.configSnapshot = JSON.stringify(payload.configSnapshot);
      if (options.preserveConversationSettings) {
        // A queued message uses its captured settings; later composer edits
        // remain the preferences for the following message.
        updateData.configSnapshot = sql`json_set(${JSON.stringify(payload.configSnapshot)}, '$.conversationSettings',
          json(coalesce(json_extract(${runs.configSnapshot}, '$.conversationSettings'),
            json_extract(${JSON.stringify(payload.configSnapshot)}, '$.conversationSettings'))))`;
      }
    }
    if (payload.conversationSettings !== undefined) {
      updateData.configSnapshot = sql`json_set(coalesce(${updateData.configSnapshot ?? runs.configSnapshot}, '{}'),
        '$.conversationSettings', json(${JSON.stringify(payload.conversationSettings)}))`;
    }
    if (payload.toolPolicySnapshot !== undefined)
      updateData.toolPolicySnapshot = JSON.stringify(payload.toolPolicySnapshot);
    if (payload.startedAt !== undefined) updateData.startedAt = payload.startedAt;
    if (payload.endedAt !== undefined) updateData.endedAt = payload.endedAt;
    if (payload.lastError !== undefined) updateData.lastError = payload.lastError;
    if (payload.stopReason !== undefined) updateData.stopReason = payload.stopReason;
    if (payload.sessionId !== undefined) updateData.sessionId = payload.sessionId;
    // Keep a handoff retryable until the new driver has acquired a session.
    if (payload.sessionId) {
      const snapshot = updateData.configSnapshot ?? runs.configSnapshot;
      updateData.configSnapshot = sql`CASE WHEN json_extract(${snapshot}, '$.handoffPending') = 1
        THEN json_remove(${snapshot}, '$.handoffPending') ELSE ${snapshot} END`;
    }

    // A new native thread can suggest an automatic title, even long after
    // the user named this chat. Keep manual renames available after a switch.
    const allowTitle = titleSource
      ? sql`NOT EXISTS (SELECT 1 FROM ${runTurns} WHERE ${runTurns.runId} = ${id}
          AND json_extract(${runTurns.metadata}, '$.handoffProviderId') IS NOT NULL)`
      : undefined;
    const { changes } = db.update(runs).set(updateData).where(and(eq(runs.id, id), allowTitle)).run();
    if (titleSource && payload.title && changes) rememberAutomaticTitle(id, payload.title, titleSource);
    return this.findRunById(id);
  },

  setInitialGoal(id: string, goal: string): { title: string | null } | null {
    const db = getDb();
    return db.transaction((tx) => {
      const current = tx.select({ goal: runs.goal, title: runs.title })
        .from(runs).where(eq(runs.id, id)).get();
      if (!current || current.goal?.trim()) return null;
      tx.update(runs).set({ goal, updatedAt: sql`(unixepoch())` })
        .where(eq(runs.id, id)).run();
      return { title: current.title };
    });
  },

  async deleteRun(id: string): Promise<void> {
    const db = getDb();
    await db.delete(runs).where(eq(runs.id, id));
  },

  async deleteRunsByWorkspaceId(workspaceId: string): Promise<void> {
    const db = getDb();
    await db.delete(runs).where(and(ownedHere(runs.ownerBackendId), eq(runs.workspaceId, workspaceId)));
  },

  /**
   * Deliberately does not touch `updatedAt`. That column is what the chat
   * sidebar prints as the row's age *and* sorts on, so it has to keep meaning
   * "when this conversation last moved". Filing a chat under a project is
   * organizing, not talking — bumping it here made an untouched chat jump to
   * the top reading "now". (Archive/unarchive still bump: the archive list
   * sorts on the same column, and a restored chat has to be findable.)
   */
  async moveToCollection(
    id: string,
    collectionId: string | null,
  ): Promise<RunResponse | null> {
    const db = getDb();
    await db
      .update(runs)
      .set({ collectionId })
      .where(eq(runs.id, id));
    return this.findRunById(id);
  },

  /**
   * Leaves `updatedAt` alone for the same reason `moveToCollection` does:
   * pinning is organizing, not talking, and bumping the column would shoot an
   * untouched chat to the top of the sidebar reading "now".
   */
  async setPinned(
    id: string,
    pinnedAt: Date | null,
  ): Promise<RunResponse | null> {
    const db = getDb();
    await db
      .update(runs)
      .set({ pinnedAt })
      .where(eq(runs.id, id));
    return this.findRunById(id);
  },

  async archiveRun(id: string): Promise<RunResponse | null> {
    const db = getDb();
    await db
      .update(runs)
      .set({ isArchived: true, updatedAt: sql`(unixepoch())` })
      .where(or(eq(runs.id, id), eq(runs.sideChatParentId, id)));
    return this.findRunById(id);
  },

  async unarchiveRun(id: string, options: { detachCollection?: boolean } = {}): Promise<RunResponse | null> {
    const db = getDb();
    await db
      .update(runs)
      .set({ isArchived: false, ...(options.detachCollection ? { collectionId: null } : {}), updatedAt: sql`(unixepoch())` })
      .where(or(eq(runs.id, id), eq(runs.sideChatParentId, id)));
    return this.findRunById(id);
  },

  // ─────────────────────────────────────────────────────────────
  // Run Context Operations
  // ─────────────────────────────────────────────────────────────
  async findContextByRun(runId: string): Promise<RunContextResponse[]> {
    const db = getDb();
    const rows = await db.select().from(runContext).where(eq(runContext.runId, runId));
    return rows.map(mapContextRowToResponse);
  },

  async insertContext(payload: CreateRunContextPayload): Promise<number> {
    const db = getDb();
    const result = await db
      .insert(runContext)
      .values({
        runId: payload.runId,
        kind: payload.kind,
        ref: payload.ref,
        content: payload.content,
        entityId: payload.entityId,
        contentHash: payload.contentHash,
        metadata: payload.metadata ? JSON.stringify(payload.metadata) : null,
      })
      .returning({ id: runContext.id });
    return result[0]?.id ?? 0;
  },

  async deleteContext(id: number): Promise<void> {
    const db = getDb();
    await db.delete(runContext).where(eq(runContext.id, id));
  },

  // ─────────────────────────────────────────────────────────────
  // Run Artifact Operations
  // ─────────────────────────────────────────────────────────────
  /**
   * Artifact bodies are append-only; report phases can be confirmed later.
   * `sinceId` yields new rows only. History refreshes also read phase changes.
   * Ordered by id (= insertion order).
   */
  async findArtifactsByRun(
    runId: string,
    sinceId?: number,
  ): Promise<RunArtifactResponse[]> {
    const db = getDb();
    const where =
      sinceId != null
        ? and(eq(runArtifacts.runId, runId), gt(runArtifacts.id, sinceId))
        : eq(runArtifacts.runId, runId);
    const rows = await db
      .select()
      .from(runArtifacts)
      .where(where)
      .orderBy(asc(runArtifacts.id));
    return rows.map(mapArtifactRowToResponse);
  },

  async findArtifactById(id: number): Promise<RunArtifactResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(runArtifacts)
      .where(eq(runArtifacts.id, id))
      .limit(1);
    return rows[0] ? mapArtifactRowToResponse(rows[0]) : null;
  },

  async findAssistantTaskArtifact(runId: string, assignmentId: string) {
    return getDb().select({ id: runArtifacts.id }).from(runArtifacts).where(and(eq(runArtifacts.runId, runId), sql`json_extract(${runArtifacts.metadata}, '$.source') = 'assistant_assignment'`, sql`json_extract(${runArtifacts.metadata}, '$.assignmentId') = ${assignmentId}`)).limit(1).get();
  },
  async findInputArtifact(runId: string, clientUserMessageId: string): Promise<RunArtifactResponse | null> {
    const rows = await getDb().select().from(runArtifacts).where(and(
      eq(runArtifacts.runId, runId),
      sql`${runArtifacts.kind} = 'user-prompt'`,
      sql`json_extract(${runArtifacts.metadata}, '$.clientUserMessageId') = ${clientUserMessageId}`,
    )).limit(1);
    return rows[0] ? mapArtifactRowToResponse(rows[0]) : null;
  },

  /** Also covers older questions that predate persisted lifecycle metadata. */
  async findAsyncQuestionSupersedingInput(runId: string, artifactId: number): Promise<number | null> {
    const rows = await getDb().select({ id: runArtifacts.id }).from(runArtifacts).where(and(
      eq(runArtifacts.runId, runId), gt(runArtifacts.id, artifactId),
      sql`${runArtifacts.kind} = 'user-prompt'`,
      sql`COALESCE(json_extract(${runArtifacts.metadata}, '$.isFromSubagent'), 0) != 1`,
      sql`COALESCE(json_extract(${runArtifacts.metadata}, '$.clientUserMessageId') =
        'codex-async-answer-' || json_extract(${runArtifacts.metadata}, '$.asyncQuestionReply.artifactId'), 0) = 0`,
    )).orderBy(asc(runArtifacts.id)).limit(1);
    return rows[0]?.id ?? null;
  },

  async dismissAsyncQuestions(runId: string, artifactId: number): Promise<boolean> {
    const rows = await getDb().update(runArtifacts).set({
      metadata: sql`json_patch(COALESCE(${runArtifacts.metadata}, '{}'), ${JSON.stringify({ asyncQuestionState: { dismissed: true } })})`,
    }).where(and(
      eq(runArtifacts.runId, runId), eq(runArtifacts.id, artifactId),
      sql`json_extract(${runArtifacts.metadata}, '$.source') = 'codex_async_questions'`,
      sql`COALESCE(json_extract(${runArtifacts.metadata}, '$.isFromSubagent'), 0) != 1`,
      sql`COALESCE(json_extract(${runArtifacts.metadata}, '$.asyncQuestionState.dismissed'), 0) != 1`,
    )).returning({ id: runArtifacts.id });
    return rows.length > 0;
  },

  /** An accepted ordinary user input retires every older unanswered question. */
  async supersedeAsyncQuestions(runId: string, inputArtifactId: number): Promise<void> {
    await getDb().update(runArtifacts).set({
      metadata: sql`json_patch(COALESCE(${runArtifacts.metadata}, '{}'), ${JSON.stringify({ asyncQuestionState: { supersededBy: inputArtifactId } })})`,
    }).where(and(
      eq(runArtifacts.runId, runId), sql`${runArtifacts.id} < ${inputArtifactId}`,
      sql`json_extract(${runArtifacts.metadata}, '$.source') = 'codex_async_questions'`,
      sql`COALESCE(json_extract(${runArtifacts.metadata}, '$.isFromSubagent'), 0) != 1`,
      sql`json_extract(${runArtifacts.metadata}, '$.asyncQuestionAnswer') IS NULL`,
      sql`json_extract(${runArtifacts.metadata}, '$.asyncQuestionState.supersededBy') IS NULL`,
    ));
  },

  /** Only accepted input may settle a question; drafts never enter the DB. */
  async recordAsyncQuestionAnswer(runId: string, answer: AsyncQuestionAnswer): Promise<boolean> {
    const artifact = await this.findArtifactById(answer.artifactId);
    if (!artifact || artifact.runId !== runId || artifact.metadata?.source !== "codex_async_questions" ||
        artifact.metadata.isFromSubagent === true ||
        readAsyncQuestions(artifact.metadata.questions).length !== answer.answers.length) return false;
    const rows = await getDb().update(runArtifacts).set({
      metadata: sql`json_patch(COALESCE(${runArtifacts.metadata}, '{}'), ${JSON.stringify({ asyncQuestionAnswer: answer })})`,
    }).where(and(
      eq(runArtifacts.id, answer.artifactId),
      eq(runArtifacts.runId, runId),
      sql`json_extract(${runArtifacts.metadata}, '$.asyncQuestionAnswer') IS NULL`,
    )).returning({ id: runArtifacts.id });
    return rows.length > 0;
  },

  findOutputArtifactKeys(runId: string): RunArtifactResponse[] {
    return getDb().select({ ...getTableColumns(runArtifacts), blobData: sql<null>`NULL`,
      content: sql<string | null>`CASE WHEN ${runArtifacts.kind} = 'user-prompt' THEN ${runArtifacts.content}
        WHEN ${runArtifacts.kind} = 'report' AND length(trim(${runArtifacts.content})) > 0 THEN '[message]' ELSE NULL END` })
      .from(runArtifacts).where(and(eq(runArtifacts.runId, runId),
        sql`${runArtifacts.kind} IN ('report', 'user-prompt', 'image', 'document', 'file')`))
      .orderBy(asc(runArtifacts.id)).all().map(mapArtifactRowToResponse);
  },

  // Setup can finish after the agent. Keep the creation row's id and time
  // unchanged across completion, cancellation and retries.
  writeWorktreeLog(runId: string, artifactId: number | undefined, worktree: WorktreeSummary): number {
    const metadata = JSON.stringify({ source: WORKTREE_LOG_SOURCE, worktree });
    if (artifactId !== undefined) {
      getDb().update(runArtifacts).set({ metadata })
        .where(and(eq(runArtifacts.runId, runId), eq(runArtifacts.id, artifactId), eq(runArtifacts.kind, "log"))).run();
      return artifactId;
    }
    return getDb().insert(runArtifacts).values({ runId, kind: "log", content: "Worktree created", metadata })
      .returning({ id: runArtifacts.id }).get().id;
  },

  async insertArtifact(payload: CreateRunArtifactPayload): Promise<number> {
    const db = getDb();
    const result = await db
      .insert(runArtifacts)
      .values({
        runId: payload.runId,
        kind: payload.kind,
        path: payload.path,
        content: payload.content,
        blobData: payload.blobData,
        entityId: payload.entityId,
        contentHash: payload.contentHash,
        metadata: payload.metadata ? JSON.stringify(payload.metadata) : null,
      })
      .returning({ id: runArtifacts.id });
    return result[0]?.id ?? 0;
  },
  async recordBridgeOutputs(runId: string, artifactId: number, outputs: unknown[]): Promise<void> {
    await getDb().update(runArtifacts).set({
      metadata: sql`json_set(coalesce(${runArtifacts.metadata}, '{}'), '$.bridgeOutputs', json(${JSON.stringify(outputs)}))`,
    }).where(and(eq(runArtifacts.runId, runId), eq(runArtifacts.id, artifactId),
      sql`json_type(${runArtifacts.metadata}, '$.bridgeOutputs') IS NULL`));
  },

  async deleteArtifact(id: number): Promise<void> {
    const db = getDb();
    await db.delete(runArtifacts).where(eq(runArtifacts.id, id));
  },

  async setReportMessagePhase(
    runId: string,
    messageId: string,
    phase: "commentary" | "partial_answer" | "final_answer",
  ): Promise<boolean> {
    const rows = await getDb().update(runArtifacts).set({
      metadata: sql`json_patch(COALESCE(${runArtifacts.metadata}, '{}'), ${JSON.stringify({ messagePhase: phase })})`,
    }).where(and(
      eq(runArtifacts.runId, runId),
      eq(runArtifacts.kind, "report"),
      sql`json_extract(${runArtifacts.metadata}, '$.providerMessageId') = ${messageId}`,
      sql`COALESCE(json_extract(${runArtifacts.metadata}, '$.isFromSubagent'), 0) = 0`,
    )).returning({ id: runArtifacts.id });
    return rows.length > 0;
  },


  // ─────────────────────────────────────────────────────────────
  // Tool Call Operations
  // ─────────────────────────────────────────────────────────────
  /**
   * Tool calls are updated in place (status/output), so the incremental cursor
   * is `updatedAt` not `id`. `>=` (not `>`) because `updated_at` is second-grained:
   * a row updated in the same second as the cursor must still be returned, or an
   * in-place update landing in that second would be lost. The cost is that the
   * boundary second is re-fetched each poll; the renderer absorbs it for free —
   * `mergeRunEvents` keeps the existing object when a re-fetched row is
   * value-identical and returns the same array reference when nothing changed,
   * so the overlap causes no re-render (see run-event-mappers.ts).
   */
  async findToolCallsByRun(
    runId: string,
    sinceUpdatedAt?: Date,
  ): Promise<ToolCallResponse[]> {
    const db = getDb();
    const where =
      sinceUpdatedAt != null
        ? and(eq(toolCalls.runId, runId), gte(toolCalls.updatedAt, sinceUpdatedAt))
        : eq(toolCalls.runId, runId);
    const rows = await db
      .select()
      .from(toolCalls)
      .where(where)
      .orderBy(asc(toolCalls.id));
    return rows.map(mapToolCallRowToResponse);
  },

  /** Lifecycle admission never needs historical tool input/output bodies. */
  async findToolCallMetadata(id: number): Promise<Record<string, unknown> | null> {
    const row = getDb().select({ metadata: toolCalls.metadata }).from(toolCalls).where(eq(toolCalls.id, id)).get();
    return row?.metadata ? safeJsonParse<Record<string, unknown>>(row.metadata) : null;
  },

  /** Native correlation needs identities and lifecycle versions, never bodies. */
  async findToolProjectionAnchors(runId: string) {
    return getDb().select({
      id: toolCalls.id, toolId: toolCalls.toolCallId, toolName: toolCalls.toolName, status: toolCalls.status,
      taskRunId: sql<string | null>`json_extract(${toolCalls.metadata}, '$.task.providerRunId')`,
      subagentRunId: sql<string | null>`json_extract(${toolCalls.metadata}, '$.subagent.providerRunId')`,
      subagentPhase: sql<string | null>`json_extract(${toolCalls.metadata}, '$.subagent.phase')`,
    }).from(toolCalls).where(eq(toolCalls.runId, runId)).orderBy(asc(toolCalls.id));
  },

  /** Claude resume correlation, without reading historical tool inputs/outputs. */
  async findClaudeTaskAnchorsByRun(runId: string) {
    const taskId = sql<string | null>`COALESCE(json_extract(${toolCalls.metadata}, '$.task.taskId'), json_extract(${toolCalls.metadata}, '$.subagent.agentId'))`;
    return getDb().select({
      toolUseId: toolCalls.toolCallId,
      taskId,
      providerRunId: sql<string | null>`json_extract(${toolCalls.metadata}, '$.task.providerRunId')`,
      parentTaskId: sql<string | null>`json_extract(${toolCalls.metadata}, '$.task.parentTaskId')`,
      taskType: sql<string | null>`json_extract(${toolCalls.metadata}, '$.task.taskType')`,
      subagentType: sql<string | null>`COALESCE(json_extract(${toolCalls.metadata}, '$.task.subagentType'), json_extract(${toolCalls.metadata}, '$.subagent.agentType'))`,
      isBackgrounded: sql<number | null>`json_extract(${toolCalls.metadata}, '$.task.isBackgrounded')`,
      ambient: sql<number | null>`json_extract(${toolCalls.metadata}, '$.task.ambient')`,
      status: sql<string | null>`json_extract(${toolCalls.metadata}, '$.task.status')`,
      phase: sql<string | null>`json_extract(${toolCalls.metadata}, '$.task.phase')`,
    }).from(toolCalls).where(and(eq(toolCalls.runId, runId), sql`${taskId} IS NOT NULL`, sql`${toolCalls.toolCallId} IS NOT NULL`))
      .orderBy(asc(toolCalls.id));
  },

  async insertToolCall(payload: CreateToolCallPayload): Promise<number> {
    const db = getDb();
    const result = await db
      .insert(toolCalls)
      .values({
        accountId: payload.accountId,
        runId: payload.runId,
        providerId: payload.providerId,
        toolCallId: payload.toolId,
        parentToolCallId: payload.parentToolCallId,
        toolName: payload.toolName,
        status: payload.status ?? "queued",
        input: payload.input ? JSON.stringify(payload.input) : null,
        startedAt: payload.startedAt,
        metadata: payload.metadata ? JSON.stringify(payload.metadata) : null,
        updatedAt: sql`(unixepoch())`,
      })
      .returning({ id: toolCalls.id });
    return result[0]?.id ?? 0;
  },

  async updateToolCall(id: number, payload: UpdateToolCallPayload): Promise<void> {
    const db = getDb();
    const updateData: Record<string, unknown> = {};

    if (payload.status !== undefined) updateData.status = payload.status;
    if (payload.parentToolCallId !== undefined) updateData.parentToolCallId = payload.parentToolCallId;
    if (payload.input !== undefined) updateData.input = JSON.stringify(payload.input);
    if (payload.output !== undefined) updateData.output = JSON.stringify(payload.output);
    if (payload.error !== undefined) updateData.error = payload.error;
    if (payload.startedAt !== undefined) updateData.startedAt = payload.startedAt;
    if (payload.endedAt !== undefined) updateData.endedAt = payload.endedAt;
    if (payload.latencyMs !== undefined) updateData.latencyMs = payload.latencyMs;
    if (payload.costMicros !== undefined) updateData.costMicros = payload.costMicros;
    if (payload.metadata !== undefined) {
      // Metadata is extended by multiple owners over a tool call's lifetime
      // (renderer plan decision, then provider completion details). Merge
      // patches so the later completion cannot erase the earlier UI decision.
      updateData.metadata = sql`json_patch(COALESCE(${toolCalls.metadata}, '{}'), ${JSON.stringify(payload.metadata)})`;
    }
    updateData.updatedAt = sql`(unixepoch())`;

    await db.update(toolCalls).set(updateData).where(eq(toolCalls.id, id));
  },

  // ─────────────────────────────────────────────────────────────
  // Run Turn Operations
  // ─────────────────────────────────────────────────────────────
  async findTurnsByRun(runId: string): Promise<RunTurnResponse[]> {
    return selectRunTurns(runId);
  },

  async findLatestTurnByRun(runId: string) {
    const turn = getDb().select({ id: runTurns.id, status: runTurns.status, metadata: runTurns.metadata })
      .from(runTurns).where(eq(runTurns.runId, runId)).orderBy(desc(runTurns.turnIndex)).get();
    return turn ? { ...turn, metadata: safeJsonParse<Record<string, unknown>>(turn.metadata) } : null;
  },

  async findActiveTurnByRun(runId: string): Promise<RunTurnResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(runTurns)
      .where(and(eq(runTurns.runId, runId), eq(runTurns.status, "active")))
      .orderBy(desc(runTurns.turnIndex))
      .limit(1);
    return rows[0] ? mapTurnRowToResponse(rows[0]) : null;
  },

  async insertTurn(payload: CreateRunTurnPayload): Promise<number> {
    const db = getDb();
    const result = await db
      .insert(runTurns)
      .values({
        runId: payload.runId,
        turnIndex: payload.turnIndex,
        promptContent: payload.promptContent,
        startedAt: payload.startedAt ?? new Date(),
        status: "active",
      })
      .returning({ id: runTurns.id });
    return result[0]?.id ?? 0;
  },

  async updateTurn(id: number, payload: UpdateRunTurnPayload): Promise<void> {
    const db = getDb();
    const updateData: Record<string, unknown> = {};

    if (payload.responseContent !== undefined) updateData.responseContent = payload.responseContent;
    if (payload.endedAt !== undefined) updateData.endedAt = payload.endedAt;
    if (payload.elapsedMs !== undefined) updateData.elapsedMs = payload.elapsedMs;
    if (payload.status !== undefined) updateData.status = payload.status;
    if (payload.inputTokens !== undefined) updateData.inputTokens = payload.inputTokens;
    if (payload.outputTokens !== undefined) updateData.outputTokens = payload.outputTokens;
    if (payload.cacheReadTokens !== undefined) updateData.cacheReadTokens = payload.cacheReadTokens;
    if (payload.cacheWriteTokens !== undefined) updateData.cacheWriteTokens = payload.cacheWriteTokens;
    if (payload.costMicros !== undefined) updateData.costMicros = payload.costMicros;
    if (payload.model !== undefined) updateData.model = payload.model;
    if (payload.modelUsage !== undefined) updateData.modelUsage = JSON.stringify(payload.modelUsage);
    if (payload.metadata !== undefined) updateData.metadata = JSON.stringify(payload.metadata);

    await db.update(runTurns).set(updateData).where(eq(runTurns.id, id));
  },

  async patchTurnMetadata(
    id: number,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const db = getDb();
    await db
      .update(runTurns)
      .set({
        metadata: sql`json_patch(COALESCE(${runTurns.metadata}, '{}'), ${JSON.stringify(metadata)})`,
      })
      .where(eq(runTurns.id, id));
  },

  async appendResponseContent(id: number, content: string): Promise<void> {
    const db = getDb();
    await db
      .update(runTurns)
      .set({
        responseContent: sql`COALESCE(${runTurns.responseContent}, '') || ${content}`,
      })
      .where(eq(runTurns.id, id));
  },

  async deleteTurnsByRun(runId: string): Promise<void> {
    const db = getDb();
    await db.delete(runTurns).where(eq(runTurns.runId, runId));
  },

  // ─────────────────────────────────────────────────────────────
  // Run Turn Changes
  // ─────────────────────────────────────────────────────────────
  async insertTurnChanges(payload: CreateRunTurnChangesPayload): Promise<string> {
    const db = getDb();
    const id = randomUUID();
    await db.insert(runTurnChanges).values({
      id,
      runId: payload.runId,
      turnId: payload.turnId,
      diffText: payload.diffText,
      filesJson: JSON.stringify(payload.files),
      additions: payload.additions,
      deletions: payload.deletions,
      truncated: payload.truncated,
    });
    return id;
  },

  async findTurnChanges(
    runId: string,
    turnId: number,
  ): Promise<RunTurnChangesDiffResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(runTurnChanges)
      .where(and(eq(runTurnChanges.runId, runId), eq(runTurnChanges.turnId, turnId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return { ...mapTurnChangesSummary(row), diffText: row.diffText };
  },

  async markTurnChangesUndone(id: string, undoneAt: Date): Promise<void> {
    const db = getDb();
    await db
      .update(runTurnChanges)
      .set({ undoneAt })
      .where(eq(runTurnChanges.id, id));
  },
};

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────
function historyTimeline(runId: string) {
  return sql`SELECT ${artifactHistoryTime} AS timestamp, 'artifact' AS source, id FROM run_artifacts WHERE run_id = ${runId}
    UNION ALL SELECT ${toolHistoryTime} AS timestamp, 'tool' AS source, id FROM tool_calls WHERE run_id = ${runId}`;
}

function promptWindow(db: ReturnType<typeof getDb>, request: ReadRunHistoryPayload, first?: RunHistoryCursor, filter?: SQL) {
  const limit = historyAnchorLimit(request);
  const anchors = db.all<RunHistoryCursor>(sql`SELECT ${artifactHistoryTime} AS timestamp, 'artifact' AS source, id
    FROM run_artifacts WHERE run_id = ${request.runId} AND kind = 'user-prompt' ${filter ? sql`AND ${filter}` : sql``}
    ORDER BY timestamp DESC, id DESC ${limit ? sql`LIMIT ${limit}` : sql``}`).reverse();
  if (first && (!anchors[0] || compareCursor(first, anchors[0]) < 0)) anchors.unshift(first);
  return historyWindow(anchors, request);
}

const planTool = inArray(sql`lower(replace(replace(replace(${toolCalls.toolName}, ' ', ''), '_', ''), '-', ''))`, PLAN_TOOL_NAMES);
const planBody = sql`CASE WHEN json_valid(${toolCalls.input}) THEN
  CASE WHEN json_type(${toolCalls.input}, '$.plan') = 'text' THEN json_extract(${toolCalls.input}, '$.plan') END END`;
const mobileToolInput = sql<string | null>`CASE WHEN ${planTool} AND length(${toolCalls.input}) > 16384 AND ${planBody} IS NOT NULL
  THEN json_object('type', 'mains/deferred-plan', 'preview', substr(${planBody}, 1, 4096)) ELSE ${mobileJson(toolCalls.input)} END`;

/** Bound bodies in SQL, before SQLite materializes them or JSON is parsed. */
function mobileJson(column: SQLWrapper): SQL<string | null> {
  return sql`CASE WHEN length(${column}) > 16384
    THEN json_object('type', 'mains/deferred-tool-output', 'chars', length(${column}), 'preview', substr(${column}, 1, 2000))
    ELSE ${column} END`;
}

function mobileMetadata(column: SQLWrapper, kind?: SQLWrapper): SQL<string | null> {
  const artifactFields = kind ? sql`
    'itemId', CASE WHEN ${kind} = 'log' AND json_extract(${column}, '$.source') = 'context_compaction'
      THEN substr(json_extract(${column}, '$.itemId'), 1, 512) END,
    'phase', CASE WHEN ${kind} = 'log' AND json_extract(${column}, '$.source') = 'context_compaction'
      THEN substr(json_extract(${column}, '$.phase'), 1, 16) END,
    'delivery', CASE WHEN ${kind} = 'user-prompt' AND json_extract(${column}, '$.delivery') = 'steer' THEN 'steer' END,
    'files', CASE WHEN ${kind} = 'user-prompt'
    AND json_type(${column}, '$.files') = 'array' AND length(json_extract(${column}, '$.files')) <= 8192
    THEN json_extract(${column}, '$.files') ELSE NULL END,` : sql``;
  return sql`CASE WHEN length(${column}) <= 16384 THEN ${column}
    WHEN json_valid(${column}) THEN json_object(
      'source', substr(json_extract(${column}, '$.source'), 1, 512),
      'kind', substr(json_extract(${column}, '$.kind'), 1, 512),
      'streamId', substr(json_extract(${column}, '$.streamId'), 1, 512),
      'agentId', substr(json_extract(${column}, '$.agentId'), 1, 512),
      'isFromSubagent', json(CASE WHEN json_extract(${column}, '$.isFromSubagent') = 1 THEN 'true' ELSE 'false' END),
      'parentToolCallId', substr(json_extract(${column}, '$.parentToolCallId'), 1, 512),
      'parentToolUseId', substr(json_extract(${column}, '$.parentToolUseId'), 1, 512),
      'turnId', CASE WHEN json_type(${column}, '$.turnId') = 'integer' THEN json_extract(${column}, '$.turnId') ELSE NULL END,
      'forkHistory', json(CASE WHEN json_extract(${column}, '$.forkHistory') = 1 THEN 'true' ELSE 'false' END),
      'forkTurnId', substr(json_extract(${column}, '$.forkTurnId'), 1, 512),
      'providerMessageId', substr(json_extract(${column}, '$.providerMessageId'), 1, 512),
      'skippedAfterQuestion', json(CASE WHEN json_extract(${column}, '$.skippedAfterQuestion') = 1 THEN 'true' ELSE 'false' END),
      'messagePhase', substr(json_extract(${column}, '$.messagePhase'), 1, 32),
      'planStatus', substr(json_extract(${column}, '$.planStatus'), 1, 16),
      'voice', json(CASE WHEN json_extract(${column}, '$.voice') = 1 THEN 'true' ELSE 'false' END),
      'inputSource', substr(json_extract(${column}, '$.inputSource'), 1, 16),
      'realtimeSessionId', substr(json_extract(${column}, '$.realtimeSessionId'), 1, 512),
      'providerTurnId', substr(json_extract(${column}, '$.providerTurnId'), 1, 512),
      'providerRootTurnId', substr(json_extract(${column}, '$.providerRootTurnId'), 1, 512),
      ${artifactFields}
      'voiceStartedAt', CASE WHEN json_type(${column}, '$.voiceStartedAt') IN ('integer', 'real')
        THEN json_extract(${column}, '$.voiceStartedAt') ELSE NULL END)
    ELSE NULL END`;
}

/** A prompt can contain unbounded tools: phone navigation uses chronological rows. */
function findMobileHistoryPage(db: ReturnType<typeof getDb>, request: ReadRunHistoryPayload): RunHistoryPage {
  const limits = mobileHistoryLimits(request);
  const allKeys = historyTimeline(request.runId);
  const timeline = request.range ? sql`SELECT * FROM (${allKeys}) WHERE ${mobileKeyCut(request.range.start, false)} AND ${mobileKeyCut(request.range.end, true)}` : allKeys;
  const first = db.get<RunHistoryCursor>(sql`SELECT * FROM (${timeline}) ORDER BY timestamp, source, id LIMIT 1`);
  const last = db.get<RunHistoryCursor>(sql`SELECT * FROM (${timeline}) ORDER BY timestamp DESC, source DESC, id DESC LIMIT 1`);
  const newer = request.direction === "newer";
  const lower = newer || request.direction === "refresh" ? request.cursor : undefined;
  const upper = request.direction === "older" ? request.cursor : request.direction === "refresh" || newer ? request.end : undefined;
  const order = newer ? sql`timestamp, source, id` : sql`timestamp DESC, source DESC, id DESC`;
  const conversation = request.conversationWindow ? mobileConversationKeys(db, request, limits.rows, first, last) : undefined;
  const keys = conversation?.keys ?? db.all<RunHistoryCursor>(sql`SELECT * FROM (${timeline}) WHERE ${and(
    lower ? mobileKeyCut(lower, false) : undefined, upper ? mobileKeyCut(upper, true) : undefined,
  ) ?? sql`1 = 1`} ORDER BY ${order} LIMIT ${limits.rows}`);
  const artifactIds = keys.filter((key) => key.source === "artifact").map((key) => key.id);
  const toolIds = keys.filter((key) => key.source === "tool").map((key) => key.id);
  const metadata = mobileMetadata(runArtifacts.metadata, runArtifacts.kind);
  const artifacts = artifactIds.length ? db.select({ ...getTableColumns(runArtifacts),
    blobData: sql<Buffer | null>`NULL`, path: sql<string | null>`substr(${runArtifacts.path}, 1, 8192)`,
    content: sql<string | null>`substr(${runArtifacts.content}, 1, 8192)`,
    metadata: sql<string | null>`CASE WHEN length(${runArtifacts.content}) > 8192
      THEN json_set(CASE WHEN json_valid(${metadata}) THEN ${metadata} ELSE '{}' END,
        '$.mobileContentDeferred', json_object('chars', length(${runArtifacts.content}))) ELSE ${metadata} END`,
  }).from(runArtifacts).where(and(eq(runArtifacts.runId, request.runId), inArray(runArtifacts.id, artifactIds))).all().map(mapArtifactRowToResponse) : [];
  const calls = toolIds.length ? db.select({ ...getTableColumns(toolCalls), input: mobileToolInput,
    output: mobileJson(toolCalls.output), metadata: mobileMetadata(toolCalls.metadata),
    error: sql<string | null>`substr(${toolCalls.error}, 1, 8192)`,
    toolName: sql<string>`substr(${toolCalls.toolName}, 1, 512)`,
  }).from(toolCalls).where(and(eq(toolCalls.runId, request.runId), inArray(toolCalls.id, toolIds))).all().map(mapToolCallRowToResponse) : [];
  const byKey = new Map<string, RunArtifactResponse | ToolCallResponse>([
    ...artifacts.map((row) => [`artifact:${row.id}`, row] as const),
    ...calls.map((row) => [`tool:${row.id}`, row] as const),
  ]);
  const explicitTurnIds = [...byKey.values()].flatMap((row) => typeof row.metadata?.turnId === "number" ? [row.metadata.turnId] : []);
  const latestTurn = selectMobileTurns(request.runId, undefined, true)[0];
  const turns = keys.length ? selectMobileTurns(request.runId, {
    first: Math.min(...keys.map((key) => key.timestamp)),
    last: Math.max(...keys.map((key) => key.timestamp)),
    ids: explicitTurnIds,
    limit: limits.rows + 1,
  }) : [];
  if (latestTurn && !turns.some((turn) => turn.id === latestTurn.id)) turns.push(latestTurn);
  const retainedTurns = new Map<number, RunTurnResponse>(latestTurn ? [[latestTurn.id, latestTurn]] : []);
  // Rows are small, but many near-threshold rows or escaped Unicode can still
  // exceed the byte budget. A row and its turn summary cross the boundary together.
  let bytes = latestTurn ? Buffer.byteLength(JSON.stringify(latestTurn)) : 0;
  const kept: RunHistoryCursor[] = [];
  for (const key of keys) {
    const row = byKey.get(`${key.source}:${key.id}`);
    if (!row) continue;
    const turn = historyEntryTurn(turns, key.timestamp,
      typeof row.metadata?.turnId === "number" ? row.metadata.turnId : undefined);
    const turnBytes = turn && !retainedTurns.has(turn.id) ? Buffer.byteLength(JSON.stringify(turn)) : 0;
    const size = Buffer.byteLength(JSON.stringify(row)) + turnBytes;
    if (bytes + size > limits.bytes - 16 * 1024) { if (conversation) continue; break; }
    bytes += size;
    if (turn) retainedTurns.set(turn.id, turn);
    kept.push(key);
  }
  if (newer || conversation) kept.sort(compareCursor);
  else kept.reverse();
  const keep = new Set(kept.map((key) => `${key.source}:${key.id}`));
  const keyByID = new Map(keys.map(key => [`${key.source}:${key.id}`, key]));
  const chronological = (source: "artifact" | "tool") => (a: { id: number }, b: { id: number }) =>
    compareCursor(keyByID.get(`${source}:${a.id}`)!, keyByID.get(`${source}:${b.id}`)!);
  const retainedArtifacts = artifacts.filter(row => keep.has(`artifact:${row.id}`)).sort(chronological("artifact"));
  const retainedCalls = calls.filter(row => keep.has(`tool:${row.id}`)).sort(chronological("tool"));
  const omittedCount = conversation ? Math.max(0, conversation.total - retainedCalls.length - retainedArtifacts.filter(mobileActivityArtifact).length) : 0;
  const start = conversation?.start ?? kept[0] ?? null;
  const end = conversation ? conversation.end : newer && kept.length && last && compareCursor(kept.at(-1)!, last) < 0
    ? historyEndAfter(kept.at(-1)!) : upper ?? request.range?.end ?? null;
  return { artifacts: retainedArtifacts,
    toolCalls: retainedCalls, turns: [...retainedTurns.values()].sort((a, b) => a.turnIndex - b.turnIndex), start, end, last: last ?? null,
    hasOlder: !!(first && start && compareCursor(first, start) < 0),
    hasNewer: !!(last && end && compareCursor(last, end) >= 0),
    ...(omittedCount > 0 && start && last ? { activity: {
      start, end: end ?? historyEndAfter(last), omittedCount,
    } } : {}),
  };
}

function mobileKeyCut(cursor: RunHistoryCursor, before: boolean): SQL {
  // The UNION sorts by this same tuple ('artifact' before 'tool').
  const boundary = sql`(${cursor.timestamp}, ${cursor.source}, ${cursor.id})`;
  return before
    ? sql`(timestamp <= ${cursor.timestamp} AND (timestamp, source, id) < ${boundary})`
    : sql`(timestamp >= ${cursor.timestamp} AND (timestamp, source, id) >= ${boundary})`;
}

function mobileActivityArtifact(row: RunArtifactResponse): boolean {
  const meta = row.metadata ?? {};
  return String(row.kind) !== "thinking" && meta.kind !== "thinking"
    && !["agent_thinking_streaming", "assistant.reasoning_delta"].includes(String(meta.source))
    && (["user-prompt", "report", "result", "command_result", "file", "document", "image", "visualization", "async_questions"].includes(row.kind)
      || row.kind === "log" && (meta.level === "error" || meta.source === "context_compaction"));
}

/** Select keys first: hidden child activity can never evict the conversation's prompts/replies. */
function mobileConversationKeys(db: ReturnType<typeof getDb>, request: ReadRunHistoryPayload, rowLimit: number, first?: RunHistoryCursor, last?: RunHistoryCursor) {
  const metadata = sql`CASE WHEN json_valid(${runArtifacts.metadata}) THEN ${runArtifacts.metadata} ELSE '{}' END`;
  const foreground = sql`coalesce(json_extract(${metadata}, '$.isFromSubagent'), 0) <> 1
    AND json_extract(${metadata}, '$.agentId') IS NULL
    AND json_extract(${metadata}, '$.parentToolCallId') IS NULL AND json_extract(${metadata}, '$.parentToolUseId') IS NULL`;
  const detail = sql`kind <> 'thinking'
    AND coalesce(json_extract(${metadata}, '$.kind'), '') <> 'thinking'
    AND coalesce(json_extract(${metadata}, '$.source'), '') NOT IN ('agent_thinking_streaming', 'assistant.reasoning_delta')
    AND (kind IN ('user-prompt', 'report', 'result', 'command_result', 'file', 'document', 'image', 'visualization', 'async_questions')
      OR (kind = 'log' AND (json_extract(${metadata}, '$.level') = 'error'
        OR json_extract(${metadata}, '$.source') = 'context_compaction')))`;
  const visible = sql`${foreground} AND ${detail}`;
  const range = promptWindow(db, request, first, foreground);
  if (!range.start || !last) return { ...range, keys: [], total: 0 };
  const start = range.start;
  const artifactKeys = (from: RunHistoryCursor, to: RunHistoryCursor | null, extra: SQL, limit: number) => db.all<RunHistoryCursor>(sql`
    SELECT ${artifactHistoryTime} AS timestamp, 'artifact' AS source, id FROM run_artifacts
    WHERE run_id = ${request.runId} AND ${historyCut(artifactHistoryTime, "artifact", runArtifacts.id, from, false)}
      ${to ? sql`AND ${historyCut(artifactHistoryTime, "artifact", runArtifacts.id, to, true)}` : sql``} AND ${extra}
    ORDER BY timestamp DESC, id DESC LIMIT ${limit}`);
  const dialogue = sql`kind IN ('user-prompt', 'report', 'result', 'command_result')`;
  const latestPrompt = artifactKeys(start, range.end, sql`kind = 'user-prompt' AND ${foreground}`, 1);
  const messages = artifactKeys(start, range.end, sql`${visible} AND ${dialogue}`, rowLimit);
  const otherVisible = artifactKeys(start, range.end, sql`${visible} AND NOT ${dialogue}`, rowLimit);
  const toolsInWindow = sql`SELECT ${toolHistoryTime} AS timestamp, 'tool' AS source, id FROM tool_calls
    WHERE run_id = ${request.runId} AND ${historyCut(toolHistoryTime, "tool", toolCalls.id, start, false)}
    ${range.end ? sql`AND ${historyCut(toolHistoryTime, "tool", toolCalls.id, range.end, true)}` : sql``}`;
  const plans = db.all<RunHistoryCursor>(sql`${toolsInWindow} AND ${planTool} AND parent_tool_call_id IS NULL
    AND coalesce(json_extract(CASE WHEN json_valid(${toolCalls.metadata}) THEN ${toolCalls.metadata} ELSE '{}' END, '$.isFromSubagent'), 0) <> 1
    ORDER BY timestamp DESC, id DESC LIMIT 20`);
  const calls = db.all<RunHistoryCursor>(sql`${toolsInWindow}
    ORDER BY CASE WHEN parent_tool_call_id IS NULL THEN 0 ELSE 1 END, timestamp DESC, id DESC LIMIT ${rowLimit}`);
  const other = artifactKeys(start, range.end, sql`1 = 1`, 4);
  const questions = artifactKeys(start, range.end, sql`${foreground} AND json_extract(${metadata}, '$.source') = 'codex_async_questions'`, 1);
  const thinking = artifactKeys(start, range.end, sql`${foreground} AND (kind = 'thinking' OR json_extract(${metadata}, '$.kind') = 'thinking'
    OR json_extract(${metadata}, '$.source') IN ('agent_thinking_streaming', 'assistant.reasoning_delta'))`, 1);
  const cursor = request.cursor;
  // A search result can be deleted before it opens; never inject a foreign or nonexistent row key.
  const focus = cursor && compareCursor(cursor, start) >= 0 && (!range.end || compareCursor(cursor, range.end) < 0)
    ? cursor.source === "artifact"
      ? db.get<RunHistoryCursor>(sql`SELECT ${artifactHistoryTime} AS timestamp, 'artifact' AS source, id FROM run_artifacts
          WHERE run_id = ${request.runId} AND id = ${cursor.id} AND ${artifactHistoryTime} = ${cursor.timestamp}`)
      : db.get<RunHistoryCursor>(sql`SELECT ${toolHistoryTime} AS timestamp, 'tool' AS source, id FROM tool_calls
          WHERE run_id = ${request.runId} AND id = ${cursor.id} AND ${toolHistoryTime} = ${cursor.timestamp}`)
    : undefined;
  const ordered: RunHistoryCursor[] = focus ? [focus] : [];
  // Keep the newest prompt with its dialogue. Budget messages newest-first, then
  // sort the retained rows chronologically for display.
  ordered.push(...questions, ...latestPrompt, ...thinking, ...messages, ...plans, ...otherVisible, ...calls, ...other);
  const unique = new Map<string, RunHistoryCursor>();
  for (const key of ordered) {
    if (unique.size === rowLimit) break;
    unique.set(`${key.source}:${key.id}`, key);
  }
  const counts = db.get<{ total: number }>(sql`SELECT (
    SELECT count(*) FROM run_artifacts WHERE run_id = ${request.runId} AND ${detail} AND ${historyCut(artifactHistoryTime, "artifact", runArtifacts.id, start, false)}
      ${range.end ? sql`AND ${historyCut(artifactHistoryTime, "artifact", runArtifacts.id, range.end, true)}` : sql``}) + (
    SELECT count(*) FROM tool_calls WHERE run_id = ${request.runId} AND ${historyCut(toolHistoryTime, "tool", toolCalls.id, start, false)}
      ${range.end ? sql`AND ${historyCut(toolHistoryTime, "tool", toolCalls.id, range.end, true)}` : sql``}) AS total`);
  return { ...range, keys: [...unique.values()], total: counts?.total ?? 0 };
}

/** Only compact progress and file summaries enter a phone page; patches stay in SQLite. */
function selectMobileTurns(runId: string, range?: { first: number; last: number; ids: number[]; limit: number }, latest = false): RunTurnResponse[] {
  const time = sql`coalesce(${runTurns.startedAt}, ${runTurns.createdAt}) * 1000`;
  const rows = getDb().select({
    turn: { ...getTableColumns(runTurns),
      promptContent: sql<string | null>`NULL`, responseContent: sql<string | null>`NULL`, modelUsage: sql<string | null>`NULL`,
      metadata: sql<string | null>`CASE WHEN json_valid(${runTurns.metadata}) THEN
        json_patch(CASE WHEN length(json_extract(${runTurns.metadata}, '$.codexPlan')) <= 16384
          THEN json_object('codexPlan', json_extract(${runTurns.metadata}, '$.codexPlan')) ELSE '{}' END,
        CASE WHEN json_extract(${runTurns.metadata}, '$.inputSource') IN ('voice', 'text')
          OR json_type(${runTurns.metadata}, '$.providerTurnId') = 'text'
          OR json_type(${runTurns.metadata}, '$.handoffProviderId') = 'text' THEN json_object(
          'priorSession', CASE WHEN json_type(${runTurns.metadata}, '$.handoffProviderId') = 'text' THEN json('true') END,
          'handoffProviderId', substr(json_extract(${runTurns.metadata}, '$.handoffProviderId'), 1, 64),
          'inputSource', json_extract(${runTurns.metadata}, '$.inputSource'),
          'providerTurnId', substr(json_extract(${runTurns.metadata}, '$.providerTurnId'), 1, 512),
          'realtimeSessionId', substr(json_extract(${runTurns.metadata}, '$.realtimeSessionId'), 1, 512)) ELSE '{}' END)
        ELSE NULL END`,
    },
    changes: { id: runTurnChanges.id,
      filesJson: sql<string>`CASE WHEN length(${runTurnChanges.filesJson}) <= 8192 THEN ${runTurnChanges.filesJson} ELSE '[]' END`,
      additions: runTurnChanges.additions, deletions: runTurnChanges.deletions,
      truncated: runTurnChanges.truncated, undoneAt: runTurnChanges.undoneAt,
    },
    fileCount: sql<number>`coalesce(json_array_length(${runTurnChanges.filesJson}), 0)`,
  }).from(runTurns).leftJoin(runTurnChanges, eq(runTurnChanges.turnId, runTurns.id))
    .where(and(eq(runTurns.runId, runId), range ? sql`(
      (${time} >= ${range.first} AND ${time} <= ${range.last})
      OR ${runTurns.id} = (SELECT id FROM run_turns WHERE run_id = ${runId}
        AND coalesce(started_at, created_at) * 1000 <= ${range.first} ORDER BY turn_index DESC LIMIT 1)
      ${range.ids.length ? sql`OR ${inArray(runTurns.id, range.ids)}` : sql``}
    )` : undefined))
    .orderBy(latest ? desc(runTurns.turnIndex) : asc(runTurns.turnIndex))
    .limit(range?.limit ?? 1).all();
  return rows.map((row) => mapTurnRowToResponse(row.turn, row.changes?.id
    ? { ...mapTurnChangesSummary(row.changes), fileCount: row.fileCount } : null));
}

function historyCut(time: SQL, source: RunHistoryCursor["source"], id: SQLWrapper, cursor: RunHistoryCursor, before: boolean): SQL {
  // Keep an explicit time bound so SQLite can seek the expression index.
  // Artifacts precede tools at equal times. Only same-source ties need an id.
  if (source === cursor.source) {
    return before
      ? sql`(${time} <= ${cursor.timestamp} AND (${time} < ${cursor.timestamp} OR ${id} < ${cursor.id}))`
      : sql`(${time} >= ${cursor.timestamp} AND (${time} > ${cursor.timestamp} OR ${id} >= ${cursor.id}))`;
  }
  if (source === "artifact") {
    return before ? sql`${time} <= ${cursor.timestamp}` : sql`${time} > ${cursor.timestamp}`;
  }
  return before ? sql`${time} < ${cursor.timestamp}` : sql`${time} >= ${cursor.timestamp}`;
}

function selectRunTurns(runId: string, start?: RunHistoryCursor, end?: RunHistoryCursor | null): RunTurnResponse[] {
  const time = sql`coalesce(${runTurns.startedAt}, ${runTurns.createdAt}) * 1000`;
  const rows = getDb().select({
    turn: runTurns,
    changes: { id: runTurnChanges.id, filesJson: runTurnChanges.filesJson, additions: runTurnChanges.additions,
      deletions: runTurnChanges.deletions, truncated: runTurnChanges.truncated, undoneAt: runTurnChanges.undoneAt },
  }).from(runTurns).leftJoin(runTurnChanges, eq(runTurnChanges.turnId, runTurns.id))
    .where(and(eq(runTurns.runId, runId),
      start ? sql`(${time} >= ${start.timestamp} OR ${runTurns.id} = (SELECT id FROM run_turns WHERE run_id = ${runId}
        AND coalesce(started_at, created_at) * 1000 <= ${start.timestamp} ORDER BY turn_index DESC LIMIT 1))` : undefined,
      end ? sql`${time} <= ${end.timestamp}` : undefined))
    .orderBy(asc(runTurns.turnIndex)).all();
  return rows.map((row) => mapTurnRowToResponse(row.turn, row.changes ? mapTurnChangesSummary(row.changes) : null));
}

function mapRunRowToResponse(row: typeof runs.$inferSelect & { previousProviderIds?: string | null }): RunResponse {
  const previousProviderIds = safeJsonParse<string[]>(row.previousProviderIds);
  return {
    ...ownershipOf(row.ownerBackendId),
    id: row.id,
    assistantId: row.assistantId,
    accountId: row.accountId,
    workspaceId: row.workspaceId,
    collectionId: row.collectionId,
    ...(row.chatSectionId ? { chatSectionId: row.chatSectionId } : {}),
    ...(row.sideChatParentId ? { sideChatParentId: row.sideChatParentId } : {}),
    spaceId: row.spaceId,
    providerId: row.providerId,
    ...(previousProviderIds?.length ? { previousProviderIds } : {}),
    mode: row.mode,
    model: row.model,
    title: row.title,
    goal: row.goal,
    status: row.status,
    systemPrompt: row.systemPrompt,
    configSnapshot: safeJsonParse(row.configSnapshot),
    toolPolicySnapshot: safeJsonParse(row.toolPolicySnapshot),
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    lastError: row.lastError,
    stopReason: row.stopReason,
    sessionId: row.sessionId,
    isArchived: row.isArchived,
    pinnedAt: row.pinnedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapContextRowToResponse(row: typeof runContext.$inferSelect): RunContextResponse {
  return {
    id: row.id,
    runId: row.runId,
    kind: row.kind,
    ref: row.ref,
    content: row.content,
    entityId: row.entityId,
    contentHash: row.contentHash,
    metadata: safeJsonParse(row.metadata),
    createdAt: row.createdAt,
  };
}

function mapArtifactRowToResponse(row: typeof runArtifacts.$inferSelect): RunArtifactResponse {
  return {
    id: row.id,
    runId: row.runId,
    kind: row.kind,
    path: row.path,
    content: row.content,
    blobData: row.blobData as Buffer | null,
    entityId: row.entityId,
    contentHash: row.contentHash,
    metadata: safeJsonParse(row.metadata),
    createdAt: row.createdAt,
  };
}

function mapTurnChangesSummary(row: {
  id: string;
  filesJson: string;
  additions: number;
  deletions: number;
  truncated: boolean;
  undoneAt: Date | null;
}): RunTurnChangesSummary {
  return {
    id: row.id,
    files: (safeJsonParse(row.filesJson) as TurnFileChange[] | null) ?? [],
    additions: row.additions,
    deletions: row.deletions,
    truncated: row.truncated,
    undoneAt: row.undoneAt,
  };
}

function mapTurnRowToResponse(
  row: typeof runTurns.$inferSelect,
  changes: RunTurnChangesSummary | null = null,
): RunTurnResponse {
  return {
    changes,
    id: row.id,
    runId: row.runId,
    turnIndex: row.turnIndex,
    promptContent: row.promptContent,
    responseContent: row.responseContent,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    elapsedMs: row.elapsedMs,
    status: row.status,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    costMicros: row.costMicros,
    model: row.model,
    modelUsage: safeJsonParse(row.modelUsage),
    metadata: safeJsonParse(row.metadata),
    createdAt: row.createdAt,
  };
}

function mapToolCallRowToResponse(row: typeof toolCalls.$inferSelect): ToolCallResponse {
  return {
    id: row.id,
    accountId: row.accountId,
    runId: row.runId,
    providerId: row.providerId,
    toolId: row.toolCallId,
    parentToolCallId: row.parentToolCallId,
    toolName: row.toolName,
    status: row.status,
    input: safeJsonParse(row.input),
    output: safeJsonParse(row.output),
    error: row.error,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    latencyMs: row.latencyMs,
    costMicros: row.costMicros,
    metadata: safeJsonParse(row.metadata),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
