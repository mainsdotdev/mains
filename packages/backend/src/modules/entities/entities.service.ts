import { nanoid } from "nanoid";
import { entitiesRepo } from "./entities.repo";
import { getConnectionWithSecrets } from "../connections";
import { fetchLinearIssueDetail } from "./entities.linear";
import type { IssueStatus } from "@mains/contracts/issue-status";
import type {
  CreateEntityPayload,
  UpdateEntityPayload,
  CreateIssuePayload,
  UpdateIssuePayload,
  EntityQueryOptions,
  IssueQueryOptions,
  SearchOptions,
  LinearIssueDetail,
} from "./entities.dto";

// ─────────────────────────────────────────────────────────────
// Entities Service
//
// Throw-style: methods return plain values and throw on failure; the
// ServiceResponse envelope is applied by handle() at the IPC seam.
// Single-item reads return null for absence (see CONTEXT.md
// "absence rule").
// ─────────────────────────────────────────────────────────────
export const entitiesService = {
  // ─────────────────────────────────────────────────────────────
  // Entity Operations
  // ─────────────────────────────────────────────────────────────
  async getAll(options: EntityQueryOptions = {}): Promise<unknown[]> {
    return entitiesRepo.findAll(options);
  },

  async getById(id: string): Promise<unknown> {
    return (await entitiesRepo.findById(id)) ?? null;
  },

  async create(payload: CreateEntityPayload): Promise<unknown> {
    return entitiesRepo.insert(nanoid(), payload);
  },

  async update(id: string, payload: UpdateEntityPayload): Promise<unknown> {
    return entitiesRepo.update(id, payload);
  },

  async delete(id: string): Promise<void> {
    await entitiesRepo.softDelete(id);
  },

  async search(query: string, options: SearchOptions = {}): Promise<unknown[]> {
    return entitiesRepo.search(query, options);
  },

  // ─────────────────────────────────────────────────────────────
  // Issue Operations
  // ─────────────────────────────────────────────────────────────
  async getAllIssues(options: IssueQueryOptions = {}): Promise<unknown[]> {
    return entitiesRepo.findAllIssues(options);
  },

  async listIssueStatuses(): Promise<IssueStatus[]> {
    return entitiesRepo.findAllIssueStatuses();
  },

  async getIssueById(entityId: string): Promise<unknown> {
    return (await entitiesRepo.findIssueById(entityId)) ?? null;
  },

  async getIssueDetail(entityId: string): Promise<LinearIssueDetail> {
    const row = await entitiesRepo.findIssueById(entityId);
    if (!row) throw new Error("Issue not found");
    if (row.issue.provider !== "linear") {
      throw new Error(`Live issue details are not supported for ${row.issue.provider}`);
    }
    if (!row.entity.externalId || !row.entity.connectionId) {
      throw new Error("Linear issue is missing its source identity");
    }

    const connection = await getConnectionWithSecrets(
      "linear",
      row.entity.connectionId,
    );
    const apiKey = connection?.secrets.apiKey;
    if (!apiKey) throw new Error("Linear connection is not available");

    return fetchLinearIssueDetail(apiKey, row.entity.externalId);
  },

  async createIssue(payload: CreateIssuePayload): Promise<unknown> {
    return entitiesRepo.insertIssue(nanoid(), payload);
  },

  async updateIssue(
    entityId: string,
    payload: UpdateIssuePayload,
  ): Promise<unknown> {
    return entitiesRepo.updateIssue(entityId, payload);
  },

  async deleteIssue(entityId: string): Promise<void> {
    await entitiesRepo.softDelete(entityId);
  },
};
