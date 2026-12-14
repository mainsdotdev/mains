import { randomUUID } from "node:crypto";
import { CHANNELS } from "@mains/contracts/channels";
import {
  CHAT_SECTION_NAME_MAX_LENGTH,
  type ChatSectionChatsQuery,
  type ChatSectionCursor,
  type ChatSectionIdentity,
  type CreateChatSectionInput,
  type SetChatSectionInput,
} from "@mains/contracts/chat-sections";
import { emit } from "../../ipc-kit/event-bus";
import { runsRepo } from "./runs.repo";

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid ${label}`);
  return value;
}

function sectionName(value: unknown): { name: string; normalizedName: string } {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > CHAT_SECTION_NAME_MAX_LENGTH) {
    throw new Error(`Enter a section name of 1 to ${CHAT_SECTION_NAME_MAX_LENGTH} characters`);
  }
  return { name, normalizedName: name.normalize("NFC").toLowerCase() };
}

function identity(input: ChatSectionIdentity): ChatSectionIdentity {
  return { accountId: requireId(input?.accountId, "account"), sectionId: requireId(input?.sectionId, "section") };
}

function emitChanged(accountId: string) {
  emit(CHANNELS.runs.chatSectionsChanged, { accountId });
}

export const chatSectionsService = {
  list(accountId: string) {
    return runsRepo.listChatSections(requireId(accountId, "account"));
  },

  listChats(input: ChatSectionChatsQuery & { cursor?: ChatSectionCursor | null }, hiddenProviderId?: string) {
    const section = identity(input);
    const providerId = input.providerId === undefined ? undefined : requireId(input.providerId, "provider");
    const { cursor, search, matchingWorkspaceIds } = input;
    if (cursor != null && (typeof cursor.id !== "string" || !cursor.id ||
        !Number.isSafeInteger(cursor.updatedAt) || !Number.isFinite(new Date(cursor.updatedAt).getTime()))) {
      throw new Error("Invalid section chat cursor");
    }
    if (search !== undefined && typeof search !== "string") throw new Error("Invalid section search");
    if (matchingWorkspaceIds !== undefined && (!Array.isArray(matchingWorkspaceIds) ||
        matchingWorkspaceIds.some((id) => typeof id !== "string"))) {
      throw new Error("Invalid section search workspaces");
    }
    return runsRepo.listChatSectionChats({ ...section, providerId, search, matchingWorkspaceIds }, cursor ?? null, hiddenProviderId);
  },

  create(input: CreateChatSectionInput) {
    const accountId = requireId(input?.accountId, "account");
    const runId = requireId(input.runId, "chat");
    const section = runsRepo.createChatSection({
      ...sectionName(input.name), id: randomUUID(), accountId, createdAt: new Date(),
    }, runId);
    emitChanged(accountId);
    return section;
  },

  rename(input: ChatSectionIdentity & { name: string }) {
    const section = identity(input);
    const { name, normalizedName } = sectionName(input.name);
    const renamed = runsRepo.renameChatSection(section, name, normalizedName);
    emitChanged(section.accountId);
    return renamed;
  },

  delete(input: ChatSectionIdentity) {
    const section = identity(input);
    runsRepo.deleteChatSection(section);
    emitChanged(section.accountId);
  },

  set(input: SetChatSectionInput) {
    const accountId = requireId(input?.accountId, "account");
    const runId = requireId(input.runId, "chat");
    const sectionId = input.sectionId === null ? null : requireId(input.sectionId, "section");
    runsRepo.setChatSection({ accountId, runId, sectionId });
    emitChanged(accountId);
  },
};
