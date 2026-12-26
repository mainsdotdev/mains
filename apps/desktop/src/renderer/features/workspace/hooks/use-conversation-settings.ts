import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
  conversationSettingsFrom, snapshotRunSettingConfig,
  type ConversationSettings, type RunSettingConfig, type SettingsChangeSource,
} from "@mains/contracts/run-settings";
import { CHANNELS } from "@mains/contracts/channels";
import { useGetProviderByIdQuery } from "@/lib/redux/api/providersApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { beginRunSettingsIntent, rememberRunSettings, setConversationSettings } from "@/lib/redux/slices/workspaceSlice";
import { store } from "@/lib/redux";
import { getTransport } from "@/lib/transport";
import { toast } from "@/components/ui";
import type { Run } from "../types";
import { hasPendingConversationSettings, persistConversationSettings } from "../lib/conversation-settings-writer";
import { providerSettingsKey } from "../../../../shared/ui-state-keys";

function settingsFingerprint(settings: ConversationSettings): string {
  return JSON.stringify([settings.model, Object.entries(settings.config).sort(([a], [b]) => a.localeCompare(b))]);
}

export function useConversationSettings({ backendId = null, providerId, ownerKey, runId, run, latestModel, draftModel, loadingRun, mirrorOnly = false, providerInactive = false, isolated = false, keepDraftSettings = false }: {
  backendId?: string | null;
  providerId: string; ownerKey: string; runId: string | null; run?: Run;
  latestModel?: string | null; draftModel?: string | null; loadingRun: boolean; mirrorOnly?: boolean; providerInactive?: boolean; isolated?: boolean; keepDraftSettings?: boolean;
}) {
  const dispatch = useAppDispatch();
  const { currentData: provider } = useGetProviderByIdQuery(providerId, { skip: !providerId });
  const owned = useAppSelector((state) => state.workspace.conversationSettingsByKey?.[ownerKey]);
  const remembered = useAppSelector((state) => state.workspace.lastRunSettingsByProvider?.[providerSettingsKey(backendId, providerId)]);
  const initializedOwner = useRef<{ key: string; backendId: string | null; draft: boolean } | null>(null);
  const observedSavedSettings = useRef(new Map<string, string>());
  const legacyModel = useAppSelector((state) => state.workspace.selectedModelByProvider[providerId]);
  const saved = useMemo(() => conversationSettingsFrom(run?.configSnapshot), [run?.configSnapshot]);
  const initial = useMemo<ConversationSettings>(() => {
    if (saved) return saved;
    if (!runId && remembered) return remembered;
    return {
      model: runId ? latestModel || run?.model || "" : draftModel || provider?.defaultModel || legacyModel || "",
      config: {
        ...snapshotRunSettingConfig(providerId, {
          thinkingMode: provider?.config?.thinking ?? true, ...provider?.config, ...run?.configSnapshot,
        }),
        ...(!runId ? { goalMode: false, planMode: false } : {}),
      },
    };
  }, [saved, remembered, run?.configSnapshot, run?.model, latestModel, draftModel, runId, legacyModel, provider, providerId]);
  const settings = owned ?? initial;
  const ready = (!runId || !!run) && (!!owned || (!mirrorOnly && (!!saved ||
    (!!provider && (!runId || !loadingRun)))));

  useLayoutEffect(() => {
    if (!ready || mirrorOnly) return;
    const previousOwner = initializedOwner.current;
    const enteringDraft = !runId && previousOwner?.key !== ownerKey;
    initializedOwner.current = { key: ownerKey, backendId, draft: !runId };
    if (runId && saved) {
      const fingerprint = settingsFingerprint(saved);
      const changed = observedSavedSettings.current.get(ownerKey) !== fingerprint;
      observedSavedSettings.current.set(ownerKey, fingerprint);
      if (changed && !hasPendingConversationSettings(getTransport(), runId)) {
        dispatch(setConversationSettings({ key: ownerKey, settings: saved }));
        return;
      }
    }
    // Switching profiles and back within a draft keeps each profile's choices.
    // Opening New Run from a conversation starts from the last run.
    const movingDraft = previousOwner?.draft && previousOwner.backendId === backendId;
    if (owned && (!enteringDraft || movingDraft || keepDraftSettings)) return;
    const next = !runId && owned && !remembered
      ? { ...owned, config: { ...owned.config, goalMode: false, planMode: false } }
      : initial;
    dispatch(setConversationSettings({ key: ownerKey, settings: next }));
    if (runId && !saved && !providerInactive) {
      void persistConversationSettings(getTransport(), runId, initial).catch((error) => {
        toast.error(error instanceof Error ? error.message : "Could not save conversation settings");
      });
    }
  }, [owned, ready, mirrorOnly, providerInactive, keepDraftSettings, dispatch, ownerKey, initial, runId, saved, remembered, backendId]);

  const beginSettingsIntent = useCallback((targetProviderId = providerId) => {
    if (mirrorOnly || isolated) return 0;
    dispatch(beginRunSettingsIntent({ backendId, providerId: targetProviderId, ownerKey }));
    return store.getState().workspace.runSettingsIntentByProvider[providerSettingsKey(backendId, targetProviderId)].revision;
  }, [mirrorOnly, isolated, dispatch, backendId, providerId, ownerKey]);

  const rememberSettings = useCallback((submitted: ConversationSettings, revision: number, targetProviderId = providerId) => {
    if (mirrorOnly || isolated) return;
    const state = store.getState().workspace;
    const intent = state.runSettingsIntentByProvider[providerSettingsKey(backendId, targetProviderId)];
    if (!intent) return;
    // Edits in this same composer during preparation belong to the accepted
    // run. Another composer's successful choice keeps its newer revision.
    const acceptedRevision = intent.ownerKey === ownerKey ? intent.revision : revision;
    const latest = state.conversationSettingsByKey?.[ownerKey] ?? submitted;
    dispatch(rememberRunSettings({ backendId, providerId: targetProviderId, settings: latest, revision: acceptedRevision }));
  }, [mirrorOnly, isolated, ownerKey, dispatch, backendId, providerId]);

  const changeSettings = useCallback(async (next: ConversationSettings, source: SettingsChangeSource = "user") => {
    if (!ready || providerInactive || store.getState().workspace.pendingRunHandoffs?.[ownerKey]) return false;
    dispatch(setConversationSettings({ key: ownerKey, settings: next }));
    const revision = source === "user" ? beginSettingsIntent() : undefined;
    if (!runId || mirrorOnly) return true;
    // Local defaults follow the selection immediately, even if the backend
    // write is still in flight when the user opens New Run.
    if (revision !== undefined) rememberSettings(next, revision);
    try {
      const transport = getTransport();
      await persistConversationSettings(transport, runId, next);
      if (!hasPendingConversationSettings(transport, runId)) {
        // An event may have fetched an older write while another local edit
        // was queued. Read the authoritative settings after the queue drains,
        // including a phone edit that arrived while this save was in flight.
        const result = await transport.invoke(CHANNELS.runs.getById, [runId]).catch(() => null);
        const updated = result?.success ? result.data as Run | null : null;
        const current = conversationSettingsFrom(updated?.configSnapshot);
        if (current && !hasPendingConversationSettings(transport, runId)) {
          dispatch(setConversationSettings({ key: ownerKey, settings: current }));
        }
      }
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save conversation settings");
      return false;
    }
  }, [ready, providerInactive, dispatch, ownerKey, runId, mirrorOnly, beginSettingsIntent, rememberSettings]);
  const saveDraftSettingsToRun = useCallback(async (id: string, submitted: ConversationSettings, isCurrent: () => boolean = () => true) => {
    if (!isCurrent()) return;
    const latest = store.getState().workspace.conversationSettingsByKey?.[ownerKey];
    if (!latest || latest === submitted || mirrorOnly) return;
    try {
      await persistConversationSettings(getTransport(), id, latest);
    } catch (error) {
      if (isCurrent()) toast.error(error instanceof Error ? error.message : "Could not save conversation settings");
    }
  }, [ownerKey, mirrorOnly]);
  const changeConfig = useCallback((patch: RunSettingConfig, source?: SettingsChangeSource) => {
    const current = store.getState().workspace.conversationSettingsByKey?.[ownerKey] ?? settings;
    return changeSettings({ ...current, config: { ...current.config, ...patch } }, source);
  }, [ownerKey, settings, changeSettings]);
  const changeModel = useCallback((model: string, source?: SettingsChangeSource) => {
    const current = store.getState().workspace.conversationSettingsByKey?.[ownerKey] ?? settings;
    return changeSettings({ ...current, model }, source);
  }, [ownerKey, settings, changeSettings]);
  return { settings, ready, changeSettings, changeConfig, changeModel, saveDraftSettingsToRun, beginSettingsIntent, rememberSettings };
}
