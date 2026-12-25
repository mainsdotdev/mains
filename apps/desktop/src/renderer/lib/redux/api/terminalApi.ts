import { CHANNELS } from "@mains/contracts/channels";
import type { TerminalCreateOptions, TerminalSession, TerminalSnapshot } from "@mains/contracts/terminal";
import { appEvents } from "../../transport";
import { baseApi } from "./baseApi";

export const terminalApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getTerminalSessions: builder.query<TerminalSession[], void>({
      query: () => ({ handler: CHANNELS.terminal.list }),
      providesTags: ["TerminalSessions"],
      async onCacheEntryAdded(_args, { dispatch, cacheEntryRemoved }) {
        const remove = appEvents.terminal.onChanged(() => {
          dispatch(terminalApi.util.invalidateTags(["TerminalSessions"]));
        });
        try { await cacheEntryRemoved; } finally { remove(); }
      },
    }),
    createTerminal: builder.mutation<TerminalSnapshot, TerminalCreateOptions>({
      query: (options) => ({ handler: CHANNELS.terminal.create, args: [options] }),
      invalidatesTags: ["TerminalSessions"],
    }),
    stopTerminal: builder.mutation<void, Pick<TerminalSession, "id" | "instanceId">>({
      query: ({ id, instanceId }) => ({
        handler: CHANNELS.terminal.destroy, args: instanceId ? [id, instanceId] : [id],
      }),
      invalidatesTags: ["TerminalSessions"],
    }),
  }),
});

export const { useGetTerminalSessionsQuery, useCreateTerminalMutation, useStopTerminalMutation } = terminalApi;
