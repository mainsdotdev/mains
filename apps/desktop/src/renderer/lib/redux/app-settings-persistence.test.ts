import { expect, it } from "vitest";
import { ASSISTANT_INFO_PANEL_WIDTH_DEFAULT } from "../layout";
import { migrateActiveMode, migrateAssistantInfoPanelWidth, migrateMcpAppPinSettings } from "./app-settings-persistence";

it("preserves old pin order for live reconciliation and removes the retired persisted field", () => {
  const saved = { _persist: { version: 3, rehydrated: true }, sidebarCollapsed: true,
    pinnedMcpAppIdsByProvider: { codex: ["old-a", "old-b"], claude_code: ["old-c"] } };
  expect(migrateMcpAppPinSettings(saved)).toEqual({
    _persist: saved._persist, sidebarCollapsed: true,
    pinnedMcpAppKeysByProvider: saved.pinnedMcpAppIdsByProvider,
  });
  expect(saved.pinnedMcpAppIdsByProvider.codex).toEqual(["old-a", "old-b"]);
});

it("keeps new pin preferences when migration is repeated and leaves fresh installs empty", () => {
  const saved = { _persist: { version: 4, rehydrated: true }, pinnedMcpAppKeysByProvider: { codex: ["new-key"] } };
  expect(migrateMcpAppPinSettings(saved)).toEqual(saved);
  expect(migrateMcpAppPinSettings({ _persist: saved._persist })).toEqual({
    _persist: saved._persist, pinnedMcpAppKeysByProvider: {},
  });
  expect(migrateMcpAppPinSettings(undefined)).toBeUndefined();
});

it.each([[4, 416], [6, 480]])("updates the Mate Details default width from version %i", (version, previousDefault) => {
  const saved = { _persist: { version, rehydrated: true }, assistantInfoPanelWidth: previousDefault };
  expect(migrateAssistantInfoPanelWidth(saved, previousDefault)).toEqual({
    ...saved, assistantInfoPanelWidth: ASSISTANT_INFO_PANEL_WIDTH_DEFAULT,
  });
  const resized = { ...saved, assistantInfoPanelWidth: 550 };
  expect(migrateAssistantInfoPanelWidth(resized, previousDefault)).toBe(resized);
  expect(migrateAssistantInfoPanelWidth(undefined, previousDefault)).toBeUndefined();
});

it("keeps one mode per backend and removes the former per-mode draft profiles", () => {
  const legacy = {
    _persist: { version: 5, rehydrated: true },
    preferredSpaceModes: { '[null,"claude"]': "chat", '["other","claude"]': "work", bad: "chat" },
    composerSpaces: { '[null,"work"]': "codex" },
    sidebarCollapsed: true,
  };
  const migrated = migrateActiveMode(legacy);
  expect(migrated).toEqual({ _persist: legacy._persist, sidebarCollapsed: true,
    activeModeByBackend: { local: "chat", other: "work" } });
  expect(migrateActiveMode(migrated)).toEqual(migrated);
});
