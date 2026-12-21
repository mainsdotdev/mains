import { baseApi } from "./baseApi";
import type { AppDispatch, RootState } from "..";
import { getTransport, type Transport } from "@/lib/transport";
import { toast } from "@/components/ui";
import { CHANNELS } from "../../../../shared/ipc-kit/channels";
import type { OnboardingSpaceSelection } from "@mains/contracts/spaces";
import type { Space } from "./spaceApi";

export interface AppSettings {
  id: string;
  accountId: string;
  activeSpaceId: string | null;
  enableWorktrees: boolean;
  showToolCalls: boolean;
  preventSleepDuringRuns: boolean;
  notifyOnRunComplete: boolean;
  notifyOnToolApproval: boolean;
  showMenuBarIcon: boolean;
  commitInstructions: string;
  prInstructions: string;
  playbookCondition?: import("@mains/contracts/playbooks").PlaybookModel | null;
  createdAt: number;
  updatedAt: number;
}

export type AppSettingsPatch = Partial<
  Pick<
    AppSettings,
    | "activeSpaceId"
    | "enableWorktrees"
    | "showToolCalls"
    | "preventSleepDuringRuns"
    | "notifyOnRunComplete"
    | "notifyOnToolApproval"
    | "showMenuBarIcon"
    | "commitInstructions"
    | "prInstructions"
    | "playbookCondition"
  >
>;

// Keep the latest click visible during a refetch, including rapid tab changes.
const pendingSpace = new WeakMap<Transport, { id: string }>();

export const appSettingsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getAppSettings: builder.query<AppSettings, void>({
      query: () => ({
        handler: CHANNELS.appSettings.get,
      }),
      transformResponse(incoming: AppSettings) {
        const pending = pendingSpace.get(getTransport());
        return pending ? { ...incoming, activeSpaceId: pending.id } : incoming;
      },
      providesTags: ["AppSettings"],
    }),

    updateAppSettings: builder.mutation<AppSettings, AppSettingsPatch>({
      query: (patch) => ({
        handler: CHANNELS.appSettings.update,
        args: [patch],
      }),
      // A Space-only switch already updated the subscribed cache synchronously.
      invalidatesTags: (_result, _error, patch) =>
        patch.activeSpaceId !== undefined && Object.keys(patch).length === 1 ? [] : ["AppSettings"],
    }),

    completeOnboarding: builder.mutation<
      { settings: AppSettings; spaceVisibility: Pick<Space, "id" | "isArchived">[] },
      OnboardingSpaceSelection
    >({
      query: (selection) => ({
        handler: CHANNELS.appSettings.completeOnboarding,
        args: [selection],
      }),
      invalidatesTags: ["AppSettings", "Spaces"],
    }),
  }),
  overrideExisting: false,
});

export const {
  useGetAppSettingsQuery,
  useLazyGetAppSettingsQuery,
  useUpdateAppSettingsMutation,
  useCompleteOnboardingMutation,
} = appSettingsApi;

/** One activeSpaceId for drafts, tab selections and handoffs. Coalesce pending writes per connection. */
export function activateSpace(spaceId: string) {
  return async (dispatch: AppDispatch, getState: () => RootState) => {
    const current = appSettingsApi.endpoints.getAppSettings.select()(getState()).data;
    if (!current || current.activeSpaceId === spaceId) return;
    const transport = getTransport();
    dispatch(appSettingsApi.util.updateQueryData("getAppSettings", undefined, (settings) => {
      settings.activeSpaceId = spaceId;
    }));
    const pending = pendingSpace.get(transport);
    if (pending) {
      pending.id = spaceId;
      return;
    }
    const selection = { id: spaceId };
    pendingSpace.set(transport, selection);
    try {
      while (getTransport() === transport) {
        const activeSpaceId = selection.id;
        const result = await dispatch(appSettingsApi.endpoints.updateAppSettings.initiate({ activeSpaceId }, { track: false }));
        if (getTransport() !== transport) return;
        if (selection.id !== activeSpaceId) continue;
        if (result.error) {
          pendingSpace.delete(transport);
          dispatch(appSettingsApi.util.invalidateTags(["AppSettings"]));
          toast.error("Could not save the active space");
        }
        return;
      }
    } finally {
      pendingSpace.delete(transport);
    }
  };
}

// ─────────────────────────────────────────────────────────────
// Typed wrappers — preserve the per-field hook surface so
// components don't need to know about the patch shape.
// Depth lives below; these are sugar.
// ─────────────────────────────────────────────────────────────

type MutationTuple<TArg> = readonly [
  (arg: TArg) => ReturnType<ReturnType<typeof useUpdateAppSettingsMutation>[0]>,
  ReturnType<typeof useUpdateAppSettingsMutation>[1],
];

function makeFieldHook<K extends keyof AppSettingsPatch>(field: K) {
  return (): MutationTuple<NonNullable<AppSettingsPatch[K]>> => {
    const [update, result] = useUpdateAppSettingsMutation();
    return [(value) => update({ [field]: value } as AppSettingsPatch), result];
  };
}

export const useSetEnableWorktreesMutation = makeFieldHook("enableWorktrees");
export const useSetShowToolCallsMutation = makeFieldHook("showToolCalls");
export const useSetPreventSleepDuringRunsMutation = makeFieldHook("preventSleepDuringRuns");
export const useSetNotifyOnRunCompleteMutation = makeFieldHook("notifyOnRunComplete");
export const useSetNotifyOnToolApprovalMutation = makeFieldHook("notifyOnToolApproval");
export const useSetShowMenuBarIconMutation = makeFieldHook("showMenuBarIcon");
export const useSetCommitInstructionsMutation = makeFieldHook("commitInstructions");
export const useSetPrInstructionsMutation = makeFieldHook("prInstructions");
