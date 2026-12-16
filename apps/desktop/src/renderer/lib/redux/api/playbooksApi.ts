import { CHANNELS } from "@mains/contracts/channels";
import type { BackendDescriptor } from "@mains/contracts/backend";
import type { Playbook, PlaybookListOptions, PlaybookSummary, PlaybookRun, PlaybookDraft, SavePlaybook, StartPlaybook,
  PlaybookIdentity, PlaybookRunSummary, PlaybookDecision } from "@mains/contracts/playbooks";
import { baseApi } from "./baseApi";

const channels = CHANNELS.playbooks;
const directory = { type: "Playbooks", id: "directory" } as const;
const book = (id: string) => ({ type: "Playbooks", id } as const);
const run = (id: string) => ({ type: "PlaybookRuns", id } as const);

export const playbooksApi = baseApi.injectEndpoints({
  endpoints: build => ({
    playbookSupport: build.query<boolean, void>({
      query: () => ({ handler: CHANNELS.backend.describe }),
      transformResponse: (data: BackendDescriptor) => data?.capabilities?.includes("playbooks") === true,
    }),
    getPlaybooks: build.query<PlaybookSummary[], PlaybookListOptions | void>({
      query: options => ({ handler: channels.getAll, args: options ? [options] : [] }),
      providesTags: [directory],
    }),
    getPlaybook: build.query<Playbook | null, string>({
      query: id => ({ handler: channels.getById, args: [id] }),
      providesTags: (_data, _error, id) => [book(id)],
    }),
    getPlaybookRun: build.query<PlaybookRun | null, string>({
      query: id => ({ handler: channels.getRun, args: [id] }),
      providesTags: (_data, _error, id) => [run(id)],
      keepUnusedDataFor: 10,
    }),
    createPlaybook: build.mutation<Playbook, PlaybookDraft>({
      query: input => ({ handler: channels.create, args: [input] }),
      invalidatesTags: [directory],
    }),
    updatePlaybook: build.mutation<Playbook, SavePlaybook & { undoFileIds: string[] }>({
      query: ({ undoFileIds, ...input }) => ({ handler: channels.update, args: undoFileIds.length ? [input, undoFileIds] : [input] }),
      invalidatesTags: (_data, _error, input) => [directory, book(input.id)],
    }),
    deletePlaybook: build.mutation<void, PlaybookIdentity>({
      query: input => ({ handler: channels.delete, args: [input] }),
      invalidatesTags: (_data, _error, input) => [directory, book(input.id)],
    }),
    setPlaybookSchedule: build.mutation<Playbook, PlaybookIdentity & { enabled: boolean }>({
      query: input => ({ handler: channels.setSchedule, args: [input] }),
      invalidatesTags: (_data, _error, input) => [directory, book(input.id)],
    }),
    runPlaybook: build.mutation<PlaybookRunSummary, StartPlaybook>({
      query: input => ({ handler: channels.runNow, args: [input] }),
      invalidatesTags: (_data, _error, input) => [directory, book(input.id), "Assistants"],
    }),
    decidePlaybook: build.mutation<void, PlaybookDecision & { approved: boolean }>({
      query: input => ({ handler: channels.decide, args: [input] }),
      invalidatesTags: (_data, _error, input) => ["Playbooks", run(input.runId)],
    }),
    retryPlaybookStep: build.mutation<void, PlaybookDecision>({
      query: input => ({ handler: channels.retry, args: [input] }),
      invalidatesTags: (_data, _error, input) => ["Playbooks", run(input.runId)],
    }),
    cancelPlaybookRun: build.mutation<void, string>({
      query: id => ({ handler: channels.cancel, args: [id] }),
      invalidatesTags: (_data, _error, id) => ["Playbooks", run(id), "Assistants"],
    }),
  }),
});

export const {
  usePlaybookSupportQuery, useGetPlaybooksQuery, useGetPlaybookQuery, useGetPlaybookRunQuery,
  useCreatePlaybookMutation, useUpdatePlaybookMutation, useDeletePlaybookMutation,
  useSetPlaybookScheduleMutation, useRunPlaybookMutation, useDecidePlaybookMutation,
  useRetryPlaybookStepMutation, useCancelPlaybookRunMutation,
} = playbooksApi;
