import { getLocalBackendId } from "../../db/backend-identity";
import { ownedHere, ownershipOf } from "../bridge";
import { eq, desc, and, sql, max } from "drizzle-orm";
import { getDb } from "../../db/client";
import { safeJsonParse } from "../../db/utils";
import { workspaces, workspaceDiffs } from "../../db/schema";
import type {
  CreateWorkspacePayload,
  UpdateWorkspacePayload,
  WorkspaceResponse,
  WorkspaceStatus,
  WorkspaceDiffResponse,
  CreateDiffPayload,
  UpdateDiffPayload,
} from "./workspace.dto";

// ─────────────────────────────────────────────────────────────
// ── Workspace ──
// ─────────────────────────────────────────────────────────────
export const workspaceRepo = {
  async findAllOwned(includeArchived = false): Promise<WorkspaceResponse[]> {
    const rows = await getDb()
      .select()
      .from(workspaces)
      .where(and(
        ownedHere(workspaces.ownerBackendId),
        includeArchived ? undefined : eq(workspaces.isArchived, false),
      ))
      .orderBy(desc(workspaces.updatedAt));
    return rows.map(mapWorkspaceRow);
  },

  async findAll(includeArchived = false): Promise<WorkspaceResponse[]> {
    const db = getDb();
    const query = db.select().from(workspaces);
    const rows = includeArchived
      ? await query.orderBy(desc(workspaces.updatedAt))
      : await query
          .where(eq(workspaces.isArchived, false))
          .orderBy(desc(workspaces.updatedAt));
    return rows.map(mapWorkspaceRow);
  },

  /**
   * The archived rows only — the complement of `findAll()`'s default.
   *
   * Ordered by `updatedAt`, which `archive()` bumps, so the list reads as
   * "most recently archived first".
   */
  async findArchived(): Promise<WorkspaceResponse[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.isArchived, true))
      .orderBy(desc(workspaces.updatedAt));
    return rows.map(mapWorkspaceRow);
  },

  async findById(id: string): Promise<WorkspaceResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, id))
      .limit(1);
    return rows[0] ? mapWorkspaceRow(rows[0]) : null;
  },

  async findByAccountId(
    accountId: string,
    includeArchived = false,
  ): Promise<WorkspaceResponse[]> {
    const db = getDb();
    const condition = includeArchived
      ? eq(workspaces.accountId, accountId)
      : and(
          eq(workspaces.accountId, accountId),
          eq(workspaces.isArchived, false),
        );
    const rows = await db
      .select()
      .from(workspaces)
      .where(condition)
      .orderBy(desc(workspaces.updatedAt));
    return rows.map(mapWorkspaceRow);
  },

  async findByRootPath(
    accountId: string,
    rootPath: string,
  ): Promise<WorkspaceResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.accountId, accountId),
          ownedHere(workspaces.ownerBackendId),
          eq(workspaces.rootPath, rootPath),
        ),
      )
      .limit(1);
    return rows[0] ? mapWorkspaceRow(rows[0]) : null;
  },

  async findByProjectId(projectId: string): Promise<WorkspaceResponse[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.projectId, projectId))
      .orderBy(desc(workspaces.updatedAt));
    return rows.map(mapWorkspaceRow);
  },

  async insert(
    payload: CreateWorkspacePayload & { id: string },
  ): Promise<string> {
    const db = getDb();
    const [last] = await db
      .select({ value: max(workspaces.sortOrder) })
      .from(workspaces)
      .where(and(ownedHere(workspaces.ownerBackendId), eq(workspaces.accountId, payload.accountId)));
    await db.insert(workspaces).values({
      ownerBackendId: getLocalBackendId(db),
      id: payload.id,
      accountId: payload.accountId,
      projectId: payload.projectId,
      name: payload.name,
      rootPath: payload.rootPath,
      repoUrl: payload.repoUrl,
      baseBranch: payload.baseBranch,
      sortOrder: (last?.value ?? -1) + 1,
      metadata: payload.metadata ? JSON.stringify(payload.metadata) : null,
      status:
        (payload as CreateWorkspacePayload & { status?: WorkspaceStatus })
          .status ?? "todo",
    });
    return payload.id;
  },

  reorder(accountId: string, orderedIds: string[]): void {
    const db = getDb();
    db.transaction(() => {
      orderedIds.forEach((id, sortOrder) => {
        db.update(workspaces)
          .set({ sortOrder })
          .where(and(ownedHere(workspaces.ownerBackendId), eq(workspaces.id, id), eq(workspaces.accountId, accountId)))
          .run();
      });
    });
  },

  async setPinned(id: string, pinnedAt: Date | null): Promise<WorkspaceResponse | null> {
    const db = getDb();
    await db.update(workspaces).set({ pinnedAt }).where(eq(workspaces.id, id));
    return this.findById(id);
  },

  async update(
    id: string,
    payload: UpdateWorkspacePayload,
  ): Promise<WorkspaceResponse | null> {
    const db = getDb();
    const updateData: Record<string, unknown> = {
      updatedAt: sql`(unixepoch())`,
    };

    if (payload.name !== undefined) updateData.name = payload.name;
    if (payload.rootPath !== undefined) updateData.rootPath = payload.rootPath;
    if (payload.repoUrl !== undefined) updateData.repoUrl = payload.repoUrl;
    if (payload.baseBranch !== undefined)
      updateData.baseBranch = payload.baseBranch;
    if (payload.metadata !== undefined)
      updateData.metadata = JSON.stringify(payload.metadata);
    if (payload.status !== undefined) updateData.status = payload.status;
    if (payload.projectId !== undefined)
      updateData.projectId = payload.projectId;

    await db.update(workspaces).set(updateData).where(eq(workspaces.id, id));
    return this.findById(id);
  },

  /** Records the checked-out branch as a hint for other Bridge devices; this
   * device keeps reading git live. Owned rows only, without bumping updatedAt. */
  async recordLastBranch(id: string, branch: string): Promise<boolean> {
    const db = getDb();
    const owned = and(eq(workspaces.id, id), ownedHere(workspaces.ownerBackendId));
    const [row] = await db.select({ metadata: workspaces.metadata }).from(workspaces).where(owned).limit(1);
    if (!row) return false;
    const metadata = safeJsonParse<Record<string, unknown>>(row.metadata) ?? {};
    if (metadata.lastBranch === branch) return false;
    await db.update(workspaces).set({ metadata: JSON.stringify({ ...metadata, lastBranch: branch }) }).where(owned);
    return true;
  },

  async delete(id: string): Promise<void> {
    const db = getDb();
    await db.delete(workspaces).where(eq(workspaces.id, id));
  },

  async deleteByProjectId(projectId: string): Promise<void> {
    const db = getDb();
    await db.delete(workspaces).where(and(ownedHere(workspaces.ownerBackendId), eq(workspaces.projectId, projectId)));
  },

  async archive(id: string): Promise<WorkspaceResponse | null> {
    const db = getDb();
    await db
      .update(workspaces)
      .set({ isArchived: true, updatedAt: sql`(unixepoch())` })
      .where(eq(workspaces.id, id));
    return this.findById(id);
  },

  async unarchive(id: string): Promise<WorkspaceResponse | null> {
    const db = getDb();
    const workspace = await this.findById(id);
    if (!workspace) return null;
    const [last] = await db
      .select({ value: max(workspaces.sortOrder) })
      .from(workspaces)
      .where(and(ownedHere(workspaces.ownerBackendId), eq(workspaces.accountId, workspace.accountId)));
    await db
      .update(workspaces)
      .set({
        isArchived: false,
        sortOrder: (last?.value ?? -1) + 1,
        updatedAt: sql`(unixepoch())`,
      })
      .where(eq(workspaces.id, id));
    return this.findById(id);
  },

  // ─────────────────────────────────────────────────────────────
  // ── Diffs ──
  // ─────────────────────────────────────────────────────────────

  async insertDiff(payload: CreateDiffPayload): Promise<string> {
    const db = getDb();
    await db.insert(workspaceDiffs).values({
      id: payload.id,
      workspaceId: payload.workspaceId,
      runId: payload.runId ?? null,
      baseRef: payload.baseRef ?? null,
      diffText: payload.diffText,
      filesJson: payload.filesJson ?? null,
      statsJson: payload.statsJson ?? null,
      untrackedJson: payload.untrackedJson ?? null,
    });
    return payload.id;
  },

  async updateDiff(id: string, payload: UpdateDiffPayload): Promise<void> {
    const db = getDb();
    await db
      .update(workspaceDiffs)
      .set({
        diffText: payload.diffText,
        filesJson: payload.filesJson ?? null,
        statsJson: payload.statsJson ?? null,
        untrackedJson: payload.untrackedJson ?? null,
        ...(payload.baseRef !== undefined ? { baseRef: payload.baseRef } : {}),
      })
      .where(eq(workspaceDiffs.id, id));
  },

  async findDiffsByWorkspace(
    workspaceId: string,
    limit = 20,
  ): Promise<WorkspaceDiffResponse[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaceDiffs)
      .where(eq(workspaceDiffs.workspaceId, workspaceId))
      .orderBy(desc(workspaceDiffs.createdAt))
      .limit(limit);
    return rows.map(mapDiffRow);
  },

  async findLatestDiffByWorkspace(
    workspaceId: string,
  ): Promise<WorkspaceDiffResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaceDiffs)
      .where(eq(workspaceDiffs.workspaceId, workspaceId))
      .orderBy(desc(workspaceDiffs.createdAt))
      .limit(1);
    return rows[0] ? mapDiffRow(rows[0]) : null;
  },

  async findLatestDiffSummaryByWorkspace(
    workspaceId: string,
  ): Promise<Omit<WorkspaceDiffResponse, "diffText"> | null> {
    const db = getDb();
    const rows = await db
      .select({
        id: workspaceDiffs.id,
        workspaceId: workspaceDiffs.workspaceId,
        runId: workspaceDiffs.runId,
        baseRef: workspaceDiffs.baseRef,
        filesJson: workspaceDiffs.filesJson,
        statsJson: workspaceDiffs.statsJson,
        untrackedJson: workspaceDiffs.untrackedJson,
        createdAt: workspaceDiffs.createdAt,
      })
      .from(workspaceDiffs)
      .where(eq(workspaceDiffs.workspaceId, workspaceId))
      .orderBy(desc(workspaceDiffs.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      runId: row.runId,
      baseRef: row.baseRef,
      files: safeJsonParse<string[]>(row.filesJson),
      stats: safeJsonParse(row.statsJson),
      untrackedFiles: safeJsonParse<string[]>(row.untrackedJson),
      createdAt: row.createdAt,
    };
  },

  async findDiffByRun(runId: string): Promise<WorkspaceDiffResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaceDiffs)
      .where(eq(workspaceDiffs.runId, runId))
      .limit(1);
    return rows[0] ? mapDiffRow(rows[0]) : null;
  },

  async findDiffByWorkspaceAndBaseRef(
    workspaceId: string,
    baseRef: string,
  ): Promise<WorkspaceDiffResponse | null> {
    const db = getDb();
    const rows = await db
      .select()
      .from(workspaceDiffs)
      .where(
        and(
          eq(workspaceDiffs.workspaceId, workspaceId),
          eq(workspaceDiffs.baseRef, baseRef),
        ),
      )
      .limit(1);
    return rows[0] ? mapDiffRow(rows[0]) : null;
  },

  async deleteDiffsByWorkspace(workspaceId: string): Promise<void> {
    const db = getDb();
    await db
      .delete(workspaceDiffs)
      .where(eq(workspaceDiffs.workspaceId, workspaceId));
  },

  async deleteDiffsByRun(runId: string): Promise<void> {
    const db = getDb();
    await db.delete(workspaceDiffs).where(eq(workspaceDiffs.runId, runId));
  },

  async deleteLatestDiffByWorkspace(workspaceId: string): Promise<void> {
    const db = getDb();
    const rows = await db
      .select({ id: workspaceDiffs.id })
      .from(workspaceDiffs)
      .where(eq(workspaceDiffs.workspaceId, workspaceId))
      .orderBy(desc(workspaceDiffs.createdAt))
      .limit(1);
    if (rows[0]) {
      await db.delete(workspaceDiffs).where(eq(workspaceDiffs.id, rows[0].id));
    }
  },


};

// ─────────────────────────────────────────────────────────────
// Row mappers
// ─────────────────────────────────────────────────────────────

function mapWorkspaceRow(
  row: typeof workspaces.$inferSelect,
): WorkspaceResponse {
  return {
    ...ownershipOf(row.ownerBackendId),
    id: row.id,
    accountId: row.accountId,
    projectId: row.projectId,
    name: row.name,
    rootPath: row.rootPath,
    repoUrl: row.repoUrl,
    baseBranch: row.baseBranch,
    metadata: safeJsonParse(row.metadata),
    status: row.status as WorkspaceStatus,
    isArchived: row.isArchived,
    sortOrder: row.sortOrder,
    pinnedAt: row.pinnedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapDiffRow(
  row: typeof workspaceDiffs.$inferSelect,
): WorkspaceDiffResponse {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    runId: row.runId,
    baseRef: row.baseRef,
    diffText: row.diffText,
    files: safeJsonParse<string[]>(row.filesJson),
    stats: safeJsonParse(row.statsJson),
    untrackedFiles: safeJsonParse<string[]>(row.untrackedJson),
    createdAt: row.createdAt,
  };
}
