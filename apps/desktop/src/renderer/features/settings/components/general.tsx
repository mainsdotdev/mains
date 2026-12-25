import { AsciiSpinner, Button, Select, Text, Toggle } from "@/components/ui";
import {
  useGetAppSettingsQuery,
  useSetShowToolCallsMutation,
  useSetPreventSleepDuringRunsMutation,
  useSetShowMenuBarIconMutation,
} from "@/lib/redux/api";
import {
  SettingsPageShell,
  SettingsSection,
  SettingsRow,
  SettingsDivider,
} from "./settings-layout";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { useAutoUpdate } from "@/hooks/use-auto-update";
import { isPrereleaseVersion } from "../../../../shared/update-lifecycle";
import { useCapabilities } from "@/lib/platform";
import { getRuntimeOS } from "../../../../shared/runtime-platform";
import { Refresh } from "@/components/ui/icons";
import { DictationLanguageSelect } from "./dictation-language-select";
import { ProfileSection } from "./profile-section";

function openReleases() {
  void window.api.shell.openExternal("https://github.com/mainsdotdev/mains/releases");
}

function UpdateButton({
  state,
  preview,
  onCheck,
  onInstall,
}: {
  state: { status: string; info: any; progress: any; error: string | null };
  /** Only stable releases are checked, so "up to date" would hide newer previews. */
  preview: boolean;
  onCheck: () => void;
  onInstall: () => void;
}) {
  switch (state.status) {
    case "available":
    case "downloading":
      return (
        <Button
          type="button"
          variant="ghost"
          disabled
          className="flex items-center gap-1"
        >
          <AsciiSpinner variant="null" kind="download" />
          Downloading...
        </Button>
      );
    case "downloaded":
      return (
        <div className="flex items-center gap-3">
          {state.error && (
            <Text
              as="span"
              size="xs"
              tone="danger"
              align="right"
              className="leading-relaxed line-clamp-2 max-w-48"
            >
              {state.error}
            </Text>
          )}
          <Button type="button" variant="primary" onClick={onInstall}>
            Restart &amp; Update
          </Button>
        </div>
      );
    case "error":
      return (
        <div className="flex items-center gap-3">
          <Text
            as="span"
            size="xs"
            tone="danger"
            align="right"
            className="leading-relaxed line-clamp-2 max-w-48"
          >
            {state.error}
          </Text>
          <Button type="button" variant="ghost" onClick={onCheck}>
            Retry
          </Button>
        </div>
      );
    case "not-available":
    case "checking":
    default:
      return (
        <div className="flex items-center gap-2">
          {state.status === "not-available" && (
            <Text as="span" size="xs" tone="subtle">
              {preview ? "No newer stable release" : "Up to date"}
            </Text>
          )}
          <Button
            type="button"
            variant="secondary"
            isLoading={state.status === "checking"}
            onClick={onCheck}
          >
            <Refresh className="w-4 h-4 mr-1" />
            Check for Updates
          </Button>
        </div>
      );
  }
}

const RUN_DETAIL_OPTIONS = [
  {
    value: "steps_with_tool_calls",
    label: "Steps with tool calls",
    description: "Show tool calls with outputs",
  },
  {
    value: "steps",
    label: "Steps",
    description: "Hide tool calls and outputs",
  },
];

function RunDetailSelect() {
  const { data: settings } = useGetAppSettingsQuery();
  const [setShowToolCalls] = useSetShowToolCallsMutation();

  const value =
    settings?.showToolCalls !== false ? "steps_with_tool_calls" : "steps";

  return (
    <Select
      value={value}
      aria-label="Run detail"
      options={RUN_DETAIL_OPTIONS}
      onChange={(val) => {
        setShowToolCalls(val === "steps_with_tool_calls");
      }}
      placeholder="Select detail level"
    />
  );
}

function PreventSleepToggle() {
  const { data: settings } = useGetAppSettingsQuery();
  const [setPreventSleep] = useSetPreventSleepDuringRunsMutation();

  return (
    <Toggle
      enabled={settings?.preventSleepDuringRuns ?? false}
      aria-label="Prevent sleep during runs"
      onChange={(val) => setPreventSleep(val)}
    />
  );
}

function MenuBarIconToggle() {
  const { data: settings } = useGetAppSettingsQuery();
  const [setShowMenuBarIcon] = useSetShowMenuBarIconMutation();

  return (
    <Toggle
      enabled={settings?.showMenuBarIcon ?? true}
      aria-label="Show menu bar icon"
      onChange={async (val) => {
        await setShowMenuBarIcon(val);
        await window.api.app.setMenuBarIconVisible(val);
      }}
    />
  );
}

export default function GeneralSettings() {
  const {
    state: updateState,
    check: checkUpdate,
    install: installUpdate,
  } = useAutoUpdate();
  const caps = useCapabilities();
  const search = SETTINGS_SEARCH.general;

  return (
    <SettingsPageShell title="General">
      <ProfileSection />

      <SettingsSection title="Run">
        <SettingsRow
          {...search.runDetail}
          description="Control how much detail is shown in run output"
        >
          <RunDetailSelect />
        </SettingsRow>
        {caps.preventSleep && (
          <>
            <SettingsDivider />
            <SettingsRow
              {...search.preventSleep}
              description="Keep your computer awake while a run is active"
            >
              <PreventSleepToggle />
            </SettingsRow>
          </>
        )}
      </SettingsSection>

      {caps.dictation && (
        <SettingsSection title="Dictation">
          <SettingsRow
            {...search.dictationLanguage}
            description="Speech stays on this Mac. A new language downloads the first time you use it"
          >
            <DictationLanguageSelect />
          </SettingsRow>
        </SettingsSection>
      )}

      {caps.windowChrome && (
        <SettingsSection title={getRuntimeOS() === "darwin" ? "Menu Bar" : "System Tray"}>
          <SettingsRow
            {...search.menuIcon}
            description="Show the Mains icon in the system status area"
          >
            <MenuBarIconToggle />
          </SettingsRow>
        </SettingsSection>
      )}

      {caps.autoUpdate && (
        <SettingsSection {...search.updates}>
          <SettingsRow
            title="Version"
            description={`Current version: v${__APP_VERSION__ ?? "1.0.0"}`}
          >
            <UpdateButton
              state={updateState}
              preview={isPrereleaseVersion(__APP_VERSION__)}
              onCheck={checkUpdate}
              onInstall={installUpdate}
            />
          </SettingsRow>
          {isPrereleaseVersion(__APP_VERSION__) && (
            <>
              <SettingsDivider />
              <SettingsRow
                title="Preview build"
                description="Updates to the next stable release automatically. Install newer previews from the releases page"
              >
                <Button variant="ghost" onClick={openReleases}>
                  View releases
                </Button>
              </SettingsRow>
            </>
          )}
        </SettingsSection>
      )}
      {caps.windowChrome && !caps.autoUpdate && (
        <SettingsSection {...search.updates}>
          <SettingsRow title="Version" description={`Current version: v${__APP_VERSION__}. Windows beta upgrades use the installer.`}>
            <Button variant="ghost" onClick={openReleases}>
              Download latest release
            </Button>
          </SettingsRow>
        </SettingsSection>
      )}
    </SettingsPageShell>
  );
}
