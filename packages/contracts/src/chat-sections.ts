export const CHAT_SECTION_NAME_MAX_LENGTH = 80;

export interface ChatSection {
  id: string;
  name: string;
}

export interface ChatSectionIdentity {
  accountId: string;
  sectionId: string;
}

export interface CreateChatSectionInput {
  accountId: string;
  runId: string;
  name: string;
}

export interface SetChatSectionInput {
  accountId: string;
  runId: string;
  sectionId: string | null;
}

export interface ChatSectionCursor {
  updatedAt: number;
  id: string;
}

export interface ChatSectionChatsQuery extends ChatSectionIdentity {
  providerId?: string;
  search?: string;
  /** Workspaces that matched project, path or branch text in the sidebar. */
  matchingWorkspaceIds?: string[];
}

export interface ChatSectionChatsPage<Chat> {
  chats: Chat[];
  nextCursor: ChatSectionCursor | null;
}

/** One expanded Code sidebar group on a paired device. */
export type MobileCodeChatsQuery = {
  accountId: string;
  cursor?: ChatSectionCursor | null;
} & ({ sectionId: string; workspaceIds?: never } | { workspaceIds: string[]; sectionId?: never });
