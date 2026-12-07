import { CHANNELS } from "@mains/contracts/channels";
import type { AssistantSkill, AssistantSkillCatalog, AssistantSkillDraft } from "@mains/contracts/assistants";
import type { AssistantCreationCatalog, AssistantMcpCatalog, UpdateAssistantMcpServers } from "@mains/contracts/assistants";
import type { Assistant, AssistantTeam, AssistantTeamWork, AssistantOverview, CreateAssistant, ChangeAssistantTeam, UpdateAssistantProfile, SaveAssistantMemory, AssistantMemory, AssistantAssignment, AssignAssistantTask, AssistantConversation, SendAssistantMessage, AssistantExecution, AssistantProfileSetupAction, AssistantPullRequestReview, ReviewPullRequestWithAssistant, SetAssistantPinned } from "@mains/contracts/assistants";
import type { PrRefInput } from "@mains/contracts/pull-requests";
import type { ImportMatePackage } from "@mains/contracts/mate-packages";
import { baseApi } from "./baseApi";
import { appEvents } from "@/lib/transport/events";
export const assistantsApi = baseApi.injectEndpoints({
    endpoints: (b) => ({
        assistantAssignment: b.query<AssistantAssignment | null, { accountId: string; id: string }>({ query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.assignment, args: [accountId, id] }), providesTags: ["Assistants"] }),
        prepareAssistantWelcome: b.mutation<void, { accountId: string; id: string }>({ query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.prepareWelcome, args: [accountId, id] }), invalidatesTags: ["Assistants"] }),
        respondAssistantWelcome: b.mutation<{ runId: string }, { accountId: string; id: string; answer: string | null; execution?: AssistantExecution }>({ query: ({ accountId, id, answer, execution }) => ({ handler: CHANNELS.assistants.respondWelcome, args: [accountId, id, answer, execution] }), invalidatesTags: ["Assistants", "AssistantChats"] }),
        setupAssistantProfile: b.mutation<void, { accountId: string; id: string; input: AssistantProfileSetupAction }>({
            query: ({ accountId, id, input }) => ({ handler: CHANNELS.assistants.setupProfile, args: [accountId, id, input] }),
            invalidatesTags: ["Assistants", "AssistantChats"],
        }),
        assistantOverview: b.query<AssistantOverview, string>({ query: accountId => ({ handler: CHANNELS.assistants.overview, args: [accountId] }), providesTags: ["Assistants"] }),
        assistantCreationCatalog: b.query<AssistantCreationCatalog, { accountId: string; spaceId: string; providerId: string }>({
            query: ({ accountId, spaceId }) => ({ handler: CHANNELS.assistants.creationCatalog, args: [accountId, spaceId] }),
            providesTags: (_result, _error, { providerId }) => ["Assistants", { type: "ProviderSkills", id: providerId }, { type: "ProviderInstalledPlugins", id: providerId }],
        }),
        assistantMcpCatalog: b.query<AssistantMcpCatalog, { accountId: string; id: string }>({
            query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.mcpCatalog, args: [accountId, id] }),
            providesTags: ["Assistants", { type: "ProviderInstalledPlugins", id: "codex" }, { type: "ProviderInstalledPlugins", id: "claude_code" }],
        }),
        setAssistantMcpServers: b.mutation<string[], UpdateAssistantMcpServers>({
            query: input => ({ handler: CHANNELS.assistants.setMcpServers, args: [input] }),
            invalidatesTags: (_result, error) => error ? [] : ["Assistants"],
            async onQueryStarted({ accountId, id, integrationChange, skillPluginChange }, { dispatch, queryFulfilled }) {
                const result = await queryFulfilled.catch(() => null);
                if (result) dispatch(assistantsApi.util.updateQueryData("assistantMcpCatalog", { accountId, id }, catalog => {
                    catalog.selected = result.data;
                    if (integrationChange) catalog.assignedIntegrations = integrationChange.ids;
                    if (skillPluginChange) catalog.assignedSkillPlugins = skillPluginChange.ids;
                }));
            },
        }),
        assistantSkillCatalog: b.query<AssistantSkillCatalog, { accountId: string; id: string; providerId: string }>({
            query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.skillCatalog, args: [accountId, id] }),
            providesTags: (_result, _error, { providerId }) => ["Assistants", { type: "ProviderSkills", id: providerId }, { type: "ProviderInstalledPlugins", id: providerId }],
            async onCacheEntryAdded({ providerId }, { dispatch, cacheEntryRemoved }) {
                const off = appEvents.providers.onSkillsUpdated(event => {
                    if (event.providerId === providerId) dispatch(baseApi.util.invalidateTags([{ type: "ProviderSkills", id: providerId }]));
                });
                try { await cacheEntryRemoved; } finally { off(); }
            },
        }),
        generateAssistantSkill: b.mutation<AssistantSkillDraft, { accountId: string; id: string; request: string }>({
            query: ({ accountId, id, request }) => ({ handler: CHANNELS.assistants.generateSkill, args: [accountId, id, request], timeoutMs: 90_000 }),
        }),
        saveAssistantSkill: b.mutation<AssistantSkill, { accountId: string; id: string; input: { draft: AssistantSkillDraft } | { document: string } }>({
            query: ({ accountId, id, input }) => ({ handler: CHANNELS.assistants.saveSkill, args: [accountId, id, input] }),
            invalidatesTags: (_result, error) => error ? [] : ["Assistants"],
        }),
        assistantTeamWork: b.query<AssistantTeamWork, { accountId: string; teamId: string }>({
            query: ({ accountId, teamId }) => ({ handler: CHANNELS.assistants.teamWork, args: [accountId, teamId], timeoutMs: 10_000 }),
            providesTags: ["AssistantTeamWork"], keepUnusedDataFor: 0,
        }),
        createAssistantTeam: b.mutation<AssistantTeam, {
            accountId: string;
            name: string;
        }>({ query: input => ({ handler: CHANNELS.assistants.createTeam, args: [input] }), invalidatesTags: ["Assistants"] }),
        createAssistant: b.mutation<Assistant, CreateAssistant>({ query: input => ({ handler: CHANNELS.assistants.create, args: [input] }), invalidatesTags: ["Assistants"] }),
        importAssistantPackage: b.mutation<Assistant, ImportMatePackage>({
            query: input => ({ handler: CHANNELS.assistants.importPackage, args: [input] }),
            invalidatesTags: ["Assistants"],
        }),
        changeAssistantTeam: b.mutation<Assistant, ChangeAssistantTeam>({ query: input => ({ handler: CHANNELS.assistants.changeTeam, args: [input] }), invalidatesTags: ["Assistants", "AssistantChats"] }),
        updateAssistantProfile: b.mutation<Assistant, UpdateAssistantProfile>({
            query: input => ({ handler: CHANNELS.assistants.updateProfile, args: [input] }),
            invalidatesTags: (_result, _error, { teamChange }) => teamChange ? ["Assistants", "AssistantChats"] : ["Assistants"],
        }),
        setAssistantPinned: b.mutation<void, SetAssistantPinned>({
            query: input => ({ handler: CHANNELS.assistants.setPinned, args: [input] }),
            invalidatesTags: (_result, error) => error ? [] : ["Assistants"],
        }),
        archiveAssistant: b.mutation<void, {
            accountId: string;
            id: string;
            archived: boolean;
        }>({ query: ({ accountId, id, archived }) => ({ handler: CHANNELS.assistants.archive, args: [accountId, id, archived] }), invalidatesTags: ["Assistants"] }),
        removeAssistant: b.mutation<void, { accountId: string; id: string }>({
            query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.remove, args: [accountId, id] }),
            invalidatesTags: ["Assistants", "AssistantChats", "Pulse"],
        }),
        saveAssistantMemory: b.mutation<AssistantMemory, SaveAssistantMemory>({ query: input => ({ handler: CHANNELS.assistants.saveMemory, args: [input] }), invalidatesTags: ["Assistants"] }),
        removeAssistantMemory: b.mutation<void, {
            accountId: string;
            id: string;
            revision: number;
        }>({ query: ({ accountId, id, revision }) => ({ handler: CHANNELS.assistants.removeMemory, args: [accountId, id, revision] }), invalidatesTags: ["Assistants"] }),
        assistantConversations: b.query<AssistantConversation[], {
            accountId: string;
            id: string;
        }>({ query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.conversations, args: [accountId, id], timeoutMs: 10_000 }), providesTags: ["AssistantChats"] }),
        sendAssistantMessage: b.mutation<{
            runId: string;
        }, SendAssistantMessage>({ query: input => ({ handler: CHANNELS.assistants.send, args: [input] }), invalidatesTags: ["AssistantChats", "Assistants"] }),
        assignAssistantTask: b.mutation<AssistantAssignment, AssignAssistantTask>({ query: input => ({ handler: CHANNELS.assistants.assign, args: [input] }), invalidatesTags: ["Assistants", "AssistantChats", "AssistantTeamWork"] }),
        reviewPullRequestWithAssistant: b.mutation<AssistantAssignment, ReviewPullRequestWithAssistant>({
            query: input => ({ handler: CHANNELS.assistants.reviewPullRequest, args: [input] }),
            invalidatesTags: ["Assistants", "AssistantChats"],
        }),
        assistantPullRequestReviews: b.query<AssistantPullRequestReview[], { accountId: string; pr: PrRefInput; selectedId?: string }>({
            query: ({ accountId, pr, selectedId }) => ({ handler: CHANNELS.assistants.pullRequestReviews, args: [accountId, pr, selectedId ?? null] }),
            providesTags: ["Assistants"],
        }),
        reconcileAssistantTask: b.mutation<AssistantAssignment, {
            accountId: string;
            id: string;
        }>({ query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.reconcile, args: [accountId, id] }), invalidatesTags: ["Assistants", "AssistantChats"] }),
        cancelAssistantTask: b.mutation<void, {
            accountId: string;
            id: string;
        }>({ query: ({ accountId, id }) => ({ handler: CHANNELS.assistants.cancel, args: [accountId, id] }), invalidatesTags: ["Assistants", "AssistantChats"] }),
        followupAssistantTask: b.mutation<void, {
            accountId: string;
            id: string;
            messageId: string;
            message: string;
        }>({ query: ({ accountId, id, messageId, message }) => ({ handler: CHANNELS.assistants.followup, args: [accountId, id, messageId, message] }), invalidatesTags: ["Assistants"] }),
    }),
});
export const { useSetupAssistantProfileMutation, useAssistantAssignmentQuery, usePrepareAssistantWelcomeMutation, useRespondAssistantWelcomeMutation, useAssistantOverviewQuery, useCreateAssistantTeamMutation, useCreateAssistantMutation, useChangeAssistantTeamMutation, useUpdateAssistantProfileMutation, useArchiveAssistantMutation, useSaveAssistantMemoryMutation, useRemoveAssistantMemoryMutation, useAssistantConversationsQuery, useSendAssistantMessageMutation, useAssignAssistantTaskMutation, useReconcileAssistantTaskMutation, useCancelAssistantTaskMutation, useFollowupAssistantTaskMutation } = assistantsApi;
export const { useAssistantSkillCatalogQuery, useGenerateAssistantSkillMutation, useSaveAssistantSkillMutation } = assistantsApi;
export const { useImportAssistantPackageMutation } = assistantsApi;
export const { useAssistantCreationCatalogQuery, useAssistantMcpCatalogQuery, useSetAssistantMcpServersMutation } = assistantsApi;
export const { useReviewPullRequestWithAssistantMutation, useAssistantPullRequestReviewsQuery, useRemoveAssistantMutation, useSetAssistantPinnedMutation, useAssistantTeamWorkQuery } = assistantsApi;
