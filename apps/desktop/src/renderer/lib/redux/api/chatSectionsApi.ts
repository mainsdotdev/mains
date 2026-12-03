import { CHANNELS } from "@mains/contracts/channels";
import type {
  ChatSection, ChatSectionChatsPage, ChatSectionChatsQuery, ChatSectionCursor, ChatSectionIdentity,
  CreateChatSectionInput, SetChatSectionInput,
} from "@mains/contracts/chat-sections";
import { baseApi } from "./baseApi";
import type { RecentRun } from "./runsApi";

export const chatSectionsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    listChatSections: builder.query<ChatSection[], string>({
      query: (accountId) => ({ handler: CHANNELS.runs.listChatSections, args: [accountId], timeoutMs: 10_000 }),
      providesTags: ["ChatSections"],
    }),
    listChatSectionChats: builder.infiniteQuery<ChatSectionChatsPage<RecentRun>, ChatSectionChatsQuery, ChatSectionCursor | null>({
      infiniteQueryOptions: {
        initialPageParam: null,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
      },
      query: ({ queryArg, pageParam }) => ({
        handler: CHANNELS.runs.listChatSectionChats, args: [{ ...queryArg, cursor: pageParam }], timeoutMs: 10_000,
      }),
      providesTags: ["ChatSections", "Runs", "RunsRecent", "Workspaces"],
    }),
    createChatSection: builder.mutation<ChatSection, CreateChatSectionInput>({
      query: (input) => ({ handler: CHANNELS.runs.createChatSection, args: [input] }),
      invalidatesTags: ["ChatSections", "RunsRecent"],
    }),
    renameChatSection: builder.mutation<ChatSection, ChatSectionIdentity & { name: string }>({
      query: (input) => ({ handler: CHANNELS.runs.renameChatSection, args: [input] }),
      invalidatesTags: ["ChatSections"],
    }),
    deleteChatSection: builder.mutation<void, ChatSectionIdentity>({
      query: (input) => ({ handler: CHANNELS.runs.deleteChatSection, args: [input] }),
      invalidatesTags: ["ChatSections", "RunsRecent"],
    }),
    setChatSection: builder.mutation<void, SetChatSectionInput>({
      query: (input) => ({ handler: CHANNELS.runs.setChatSection, args: [input] }),
      invalidatesTags: ["ChatSections", "RunsRecent"],
    }),
  }),
});

export const {
  useListChatSectionsQuery,
  useListChatSectionChatsInfiniteQuery,
  useCreateChatSectionMutation,
  useRenameChatSectionMutation,
  useDeleteChatSectionMutation,
  useSetChatSectionMutation,
} = chatSectionsApi;
