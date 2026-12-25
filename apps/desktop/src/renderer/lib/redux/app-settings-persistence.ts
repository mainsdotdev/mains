import { isModeId, type ModeId } from "@mains/contracts/modes";
import type { PersistedState } from "redux-persist";
import { ASSISTANT_INFO_PANEL_WIDTH_DEFAULT } from "../layout";

/** Keep legacy entry ids until live app metadata can resolve their plugin owner. */
export function migrateMcpAppPinSettings(state: PersistedState): PersistedState {
  if (!state) return state;
  const saved = state as typeof state & {
    pinnedMcpAppIdsByProvider?: Record<string, string[]>;
    pinnedMcpAppKeysByProvider?: Record<string, string[]>;
  };
  const { pinnedMcpAppIdsByProvider, ...rest } = saved;
  const migrated = { ...rest, pinnedMcpAppKeysByProvider: {
    ...pinnedMcpAppIdsByProvider, ...saved.pinnedMcpAppKeysByProvider,
  } };
  return migrated;
}

/** Update the old default width for the Mate Details panel. */
export function migrateAssistantInfoPanelWidth(state: PersistedState, previousDefault: number) {
  if (!state || (state as { assistantInfoPanelWidth?: number }).assistantInfoPanelWidth !== previousDefault) return state;
  return { ...state, assistantInfoPanelWidth: ASSISTANT_INFO_PANEL_WIDTH_DEFAULT };
}

/** Collapse the old per-Space preferences once, leaving the backend's activeSpaceId intact. */
export function migrateActiveMode(state: PersistedState): PersistedState {
  if (!state) return state;
  const { preferredSpaceModes, ...rest } = state as typeof state & {
    preferredSpaceModes?: Record<string, unknown>;
    composerSpaces?: unknown;
    activeModeByBackend?: Record<string, ModeId>;
  };
  delete rest.composerSpaces;
  const modes: Record<string, ModeId> = {};
  for (const [key, value] of Object.entries(preferredSpaceModes ?? {})) {
    if (!isModeId(value)) continue;
    try {
      const parts: unknown = JSON.parse(key);
      if (Array.isArray(parts) && parts.length === 2 && (parts[0] === null || typeof parts[0] === "string")) {
        modes[parts[0] ?? "local"] = value;
      }
    } catch { /* Ignore malformed legacy keys. */ }
  }
  const migrated = { ...rest, activeModeByBackend: { ...modes, ...rest.activeModeByBackend } };
  return migrated;
}

/** Code always lists chats by project. Keep source filters and expanded groups. */
export function removeSidebarViewSettings(state: PersistedState): PersistedState {
  if (!state) return state;
  const settings: typeof state & { developerSidebarView?: unknown; workspaceListGrouping?: unknown } = { ...state };
  delete settings.developerSidebarView;
  delete settings.workspaceListGrouping;
  return settings;
}

export function removeTabStyleSetting(state: PersistedState): PersistedState {
  if (!state) return state;
  const settings: typeof state & { tabStyle?: unknown } = { ...state };
  delete settings.tabStyle;
  return settings;
}

export function removeWorkspacePanelSettings(state: PersistedState): PersistedState {
  if (!state) return state;
  const settings: typeof state & {
    rightPanelOpen?: boolean;
    rightPanelWidth?: number;
    rightPaneByContext?: Record<string, unknown>;
  } = { ...state };
  delete settings.rightPanelOpen;
  delete settings.rightPanelWidth;
  if (settings.rightPaneByContext) {
    settings.rightPaneByContext = Object.fromEntries(
      Object.entries(settings.rightPaneByContext).filter(([, pane]) => pane !== "workspace"),
    );
  }
  return settings;
}
