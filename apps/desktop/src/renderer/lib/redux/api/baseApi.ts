import { createApi, BaseQueryFn } from '@reduxjs/toolkit/query/react';
import type { ServiceResponse } from '../../../../shared/ipc-kit/service-response';
import { getTransport } from '../../transport';

// `handler` is a "domain:action" channel (from CHANNELS); `args` are the
// positional arguments. The call is routed through the active transport
// (local Electron IPC by default), not `window.api` directly, so the same
// endpoints can target a remote backend by swapping the transport.
// See docs/design/remote-backend.md.
//
// The base query owns unwrapping: the ServiceResponse envelope is opened HERE,
// exactly once — endpoints receive plain `T` and must not re-unwrap in
// `transformResponse`. See CONTEXT.md "assertOk / assertFail / unwrap".
const ipcBaseQuery = (): BaseQueryFn<
  {
    handler: string;
    args?: any[];
    cancel?: { handler: string; args: unknown[] };
    /** Bounds a read so it can be retried if the transport never replies. */
    timeoutMs?: number;
  },
  unknown,
  unknown
> => async ({ handler, args = [], cancel, timeoutMs }, { signal }) => {
  const transport = getTransport();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const abort = () => {
    if (cancel) void transport.invoke(cancel.handler, cancel.args).catch(() => {});
  };
  if (cancel && signal.aborted) return { error: 'Request cancelled' };
  if (cancel) signal.addEventListener('abort', abort, { once: true });
  try {
    const request: Promise<ServiceResponse<unknown>> = transport.invoke(handler, args);
    const result = await (timeoutMs === undefined ? request : Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('The request timed out.')), timeoutMs);
      }),
    ]));

    if (cancel && (signal.aborted || getTransport() !== transport)) return { error: 'Request cancelled' };

    if (!result.success) {
      return { error: result.error };
    }

    return { data: result.data };
  } catch (error: any) {
    return {
      error: {
        status: 'CUSTOM_ERROR',
        error: error.message || 'An error occurred',
      },
    };
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (cancel) signal.removeEventListener('abort', abort);
  }
};

export const baseApi = createApi({
  reducerPath: 'api',
  baseQuery: ipcBaseQuery(),
  // Drop unused cache entries after 60s by default to keep RAM bounded.
  // Individual endpoints can override this if they need longer retention.
  keepUnusedDataFor: 60,
  refetchOnFocus: true,
  refetchOnReconnect: true,
  tagTypes: [
    'Assistants', 'AssistantChats', 'AssistantTeamWork',
    'Bridge',
    'ConnectionState',
    'Connection',
    'Atlas',
    'AtlasPage',
    'Collections',
    'CollectionSources',
    'Entity',
    'Task',
    'Issue',
    'IssueStatus',
    'IssueStates',
    'Account',
    'Spaces',
    'AppSettings',
    'HomeCardSettings',
    'Providers',
    'ProviderModels',
    'ProviderCommands',
    'ProviderSkills',
    'ProviderPlugins',
    'ProviderHooks',
    'ProviderInstalledPlugins',
    'ProviderAccountInfo',
    'ProviderRateLimits',
    'ProviderMemory',
    'ToolCalls',
    'Workspaces',
    'WorkspaceGitStates',
    'Runs',
    'RunsRecent',
    'ChatSections',
    'RunContext',
    'RunArtifacts',
    'RunOutputs',
    'RunTurns',
    'ProjectResources',
    'ProjectIssues',
    'WorkspaceDiffs',
    'Reviews',
    'ReviewFindings',
    'Projects',
    'Updates',
    'InstalledApps',
    'AppsForFile',
    'Stats',
    'TerminalSessions',
    'WorkspaceActivity',
    'Automations',
    'Pulse',
    'Playbooks',
    'PlaybookRuns',
    'ProjectSignals',
    'PullRequests',
    'PullRequestDetail',
    'PullRequestWatch',
  ],
  endpoints: () => ({}),
});
