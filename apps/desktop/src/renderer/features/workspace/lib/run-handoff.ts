import { providerSupportsMode, type ModeId } from "@mains/contracts/modes";
import { isProviderId } from "@mains/contracts/provider-ids";
import type { HandoffModelSelection } from "@mains/contracts/run-handoff";
import { conversationSettingsFrom } from "@mains/contracts/run-settings";
import type { Space } from "@/lib/redux/api/spaceApi";
import type { AppDispatch, RootState } from "@/lib/redux";
import { getProviderVariantById } from "@/lib/provider-variants";
import { runsApi } from "@/lib/redux/api/runsApi";
import { clearRunDirectoryDraft, setConversationSettings, setRunHandoffPending } from "@/lib/redux/slices/workspaceSlice";
import { appApi, getTransport } from "@/lib/transport";
import { toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import type { Run } from "../types";
import { waitForConversationSettings } from "./conversation-settings-writer";

type HandoffRun = Pick<Run, "sideChatParentId" | "id" | "mode" | "providerId" | "workspaceId" | "status" | "assistantId" | "isReplica" | "configSnapshot">;

export interface ComposerHandoff {
  targetSpaceId: string;
  selection: HandoffModelSelection;
}

export function supportsHandoff(run: HandoffRun) {
  return !run.sideChatParentId && !!run.mode && (run.mode !== "developer" || !!run.workspaceId) && !run.assistantId && !run.isReplica &&
    !run.configSnapshot?.htmlAppEditRunId && !run.configSnapshot?.atlasImage &&
    isProviderId(run.providerId) && providerSupportsMode(run.providerId, run.mode);
}

/** A draft can pick any profile. An existing chat keeps its own Space and
 * offers one destination per other provider, preferring the current mode. */
export function composerProviderSpaces(spaces: Space[], providers: { id: string }[], mode: ModeId,
  activeSpaceId: string, currentProviderId?: string) {
  const available = spaces.filter((space) => !space.isArchived && isProviderId(space.providerId) &&
    providerSupportsMode(space.providerId, mode) &&
    providers.some((provider) => provider.id === space.providerId));
  return currentProviderId ? handoffProviderSpaces(available, mode, activeSpaceId, currentProviderId) : available;
}

export function handoffProviderSpaces(available: Space[], mode: ModeId, activeSpaceId: string, currentProviderId: string) {
  const targets = new Map<string, Space>();
  for (const space of available) {
    if (space.providerId === currentProviderId) continue;
    const current = targets.get(space.providerId);
    if (!current || (current.mode !== mode && space.mode === mode)) targets.set(space.providerId, space);
  }
  return available.filter((space) => space.id === activeSpaceId || targets.get(space.providerId) === space);
}

export function handoffRun(run: HandoffRun, targetSpaceId: string, selection?: HandoffModelSelection) {
  return async (dispatch: AppDispatch, getState: () => RootState): Promise<Run | null> => {
    const transport = getTransport();
    const key = runOwnerKey(getState().backends.activeBackendId, run.id);
    if (!supportsHandoff(run) || run.status === "running" || run.status === "queued" ||
        getState().workspace.pendingRunHandoffs[key]) return null;
    if (getState().runQueue?.byOwner[key]?.messages.length) {
      toast.error("Finish or remove queued messages before changing providers.");
      return null;
    }
    dispatch(setRunHandoffPending({ key, pending: true }));
    try {
      await waitForConversationSettings(transport, run.id);
      if (getTransport() !== transport) return null;
      const result = await appApi.runs.handoffInPlace({
        runId: run.id, sourceProviderId: run.providerId, targetSpaceId, ...(selection && { selection }),
      });
      if (getTransport() !== transport) return null;
      if (!result.success) throw new Error(result.error);
      const updated: Run = result.data;
      if (!getProviderVariantById(updated.providerId)?.supportsAdditionalDirectories) {
        dispatch(clearRunDirectoryDraft(key));
      }
      const settings = conversationSettingsFrom(updated.configSnapshot);
      if (settings) dispatch(setConversationSettings({ key, settings }));
      return updated;
    } catch (error) {
      if (getTransport() === transport) toast.error(extractErrorMessage(error, "Could not switch providers."));
      return null;
    } finally {
      dispatch(setRunHandoffPending({ key, pending: false }));
      if (getTransport() === transport) dispatch(runsApi.util.invalidateTags(["Runs", "RunsRecent", "ChatSections"]));
    }
  };
}
