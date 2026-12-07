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
export function migrateAssistantInfoPanelWidth(state: PersistedState) {
  if (!state || (state as { assistantInfoPanelWidth?: number }).assistantInfoPanelWidth !== 416) return state;
  return { ...state, assistantInfoPanelWidth: ASSISTANT_INFO_PANEL_WIDTH_DEFAULT };
}
