import { Fragment, useState, type ReactNode } from "react";
import {
  Button,
  getSegmentedTabId,
  SegmentedTabs,
  Select,
  Slider,
  Toggle,
  toast,
  type SelectOption,
} from "@/components/ui";
import { Undo } from "@/components/ui/icons";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  setCodeFontSize,
  setFontFamily,
  setGlassEffects,
  setInterfaceFontSize,
  setNavRailAutoHide,
  setTabStyle,
  type TabStyle,
} from "@/lib/redux/slices/appSettingsSlice";
import {
  CODE_FONT_OPTIONS,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  fontFamilyLabel,
  fontFamilyOptions,
  loadInstalledFontFamilies,
  uiFontOptions,
} from "@/lib/appearance-fonts";
import {
  GLASS_EFFECTS_AVAILABLE,
  appThemesFor,
  editAppearanceChoice,
  paintedPalette,
  resolveAppearance,
  type AppearanceChoice,
  type ThemeAccentSource,
  type ThemeAppearance,
} from "@/lib/app-themes";
import {
  getProviderVariantById,
  type ProviderVariantDescriptor,
} from "@/lib/provider-variants";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useAppThemeSettings } from "@/hooks/use-app-theme";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useCapabilities, useIsMobile } from "@/lib/platform";
import { isMacDesktop } from "@/lib/platform/platform";
import {
  SettingsDivider,
  SettingsPageShell,
  SettingsRow,
  SettingsSection,
} from "./settings-layout";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { ThemePicker, ThemeSelect, type ThemeValue } from "./theme-picker";
import { ThemePresetStrip, type ThemePresetOption } from "./theme-preset-strip";
import { ColorField } from "./color-field";
import { AppIconPicker } from "./app-icon-picker";

const ALL_PROVIDERS = "all";
const search = SETTINGS_SEARCH.appearance;
/** The "Default (…)" entry of a provider scope: follow the default. */
const INHERIT = "inherit";

const APPEARANCE_TITLES: Record<ThemeAppearance, string> = {
  light: "Light theme",
  dark: "Dark theme",
};

const APPEARANCE_TABS: { value: ThemeAppearance; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const APPEARANCE_TABS_ID = "appearance-colors-tabs";
const APPEARANCE_PANEL_ID = "appearance-colors-panel";
const COLORS_TAB_LIST_CLASS = "bg-primary-50 dark:bg-primary/6";
const COLORS_TAB_INDICATOR_CLASS = "bg-primary-200/50 dark:bg-primary/14";
const TAB_STYLE_OPTIONS: { value: TabStyle; label: string }[] = [
  { value: "rectangular", label: "Rectangular" },
  { value: "rounded", label: "Rounded" },
];

/** A small reset beside a field that holds an edit. */
function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="icon" tooltip={label} aria-label={label} onClick={onClick}>
      <Undo className="size-3.5" />
    </Button>
  );
}

/**
 * The theme for the current scope, one appearance at a time behind Light /
 * Dark tabs: the preset, and the edits on top of it. In a provider scope the
 * preset strip leads with "Default"; while it's picked the fields show the
 * default's values, and editing one takes the appearance over for that
 * provider, starting from the default.
 */
function AppearanceCard({
  appearance,
  onAppearanceChange,
  provider,
  scopePicker,
}: {
  appearance: ThemeAppearance;
  onAppearanceChange: (appearance: ThemeAppearance) => void;
  /** The scope's provider; `null` edits the default. */
  provider: ProviderVariantDescriptor | null;
  scopePicker: ReactNode;
}) {
  const [settings, change] = useAppThemeSettings();
  const providerId = provider?.providerId ?? null;
  const inherited = settings.default[appearance];
  const own = providerId
    ? settings.providers[providerId]?.[appearance]
    : inherited;
  const choice = own ?? inherited;
  const resolved = resolveAppearance(choice, appearance);
  const painted = paintedPalette(resolved, appearance);
  const title = APPEARANCE_TITLES[appearance];

  const commit = (next: AppearanceChoice | null) =>
    change({ providerId, appearance, choice: next });
  const edit = (patch: Partial<AppearanceChoice>) =>
    commit(editAppearanceChoice(choice, patch));

  const presets: ThemePresetOption[] = appThemesFor(appearance).map(
    (preset) => ({
      value: preset.id,
      label: preset.name,
      choice: { theme: preset.id, accent: "theme" },
    }),
  );
  const presetName = (id: string) =>
    presets.find((option) => option.value === id)?.label ?? presets[0].label;
  const presetOptions = providerId
    ? [
        {
          value: INHERIT,
          label: "Default",
          hint: presetName(inherited.theme),
          // The default as it paints, edits included.
          choice: inherited,
        },
        ...presets,
      ]
    : presets;
  const presetValue =
    providerId && !own
      ? INHERIT
      : presets.some((option) => option.value === choice.theme)
        ? choice.theme
        : presets[0].value;

  const accentOptions: SelectOption<ThemeAccentSource>[] = [
    { value: "theme", label: "Theme" },
    { value: "custom", label: "Custom" },
  ];

  return (
    <SettingsSection
      {...search.colors}
      titleActions={scopePicker}
      actions={
        <SegmentedTabs
          id={APPEARANCE_TABS_ID}
          value={appearance}
          onChange={onAppearanceChange}
          options={APPEARANCE_TABS}
          panelId={APPEARANCE_PANEL_ID}
          aria-label="Appearance to edit"
          className={`min-w-32 ${COLORS_TAB_LIST_CLASS}`}
          indicatorClassName={COLORS_TAB_INDICATOR_CLASS}
        />
      }
    >
      <div
        id={APPEARANCE_PANEL_ID}
        role="tabpanel"
        aria-labelledby={getSegmentedTabId(APPEARANCE_TABS_ID, appearance)}
      >
        <div className="py-4">
          <ThemePresetStrip
            appearance={appearance}
            options={presetOptions}
            value={presetValue}
            aria-label={`${title} preset`}
            onChange={(value) =>
              commit(
                value === INHERIT
                  ? null
                  : editAppearanceChoice(choice, {
                      theme: value,
                      // A new preset brings its own colours.
                      background: undefined,
                      foreground: undefined,
                      contrast: undefined,
                    }),
              )
            }
          />
        </div>

        <SettingsDivider />
        <SettingsRow
          {...search.accent}
          description="Buttons, links and focus"
        >
          <div className="flex items-center gap-2">
            <Select
              value={choice.accent}
              aria-label={`${title} accent source`}
              options={accentOptions}
              size="s"
              onChange={(accent) =>
                edit(
                  accent === "custom"
                    ? { accent, accentColor: choice.accentColor ?? painted.accent }
                    : { accent },
                )
              }
            />
            <ColorField
              value={painted.accent}
              aria-label={`${title} accent`}
              onChange={(color) => edit({ accent: "custom", accentColor: color })}
            />
          </div>
        </SettingsRow>

        {(["background", "foreground"] as const).map((key) => (
          <Fragment key={key}>
            <SettingsDivider />
            <SettingsRow
              {...search[key]}
              description={
                key === "background"
                  ? "The content surface; the frame and panels derive from it"
                  : "Text; secondary text and borders derive from it"
              }
            >
              <div className="flex items-center gap-2">
                {choice[key] !== undefined && (
                  <ResetButton
                    label={`Reset ${key} to the preset`}
                    onClick={() => edit({ [key]: undefined })}
                  />
                )}
                <ColorField
                  value={painted[key]}
                  aria-label={`${title} ${key}`}
                  onChange={(color) => edit({ [key]: color })}
                />
              </div>
            </SettingsRow>
          </Fragment>
        ))}

        <SettingsDivider />
        <SettingsRow
          {...search.contrast}
          description="Pulls secondary text toward the foreground; surfaces stay put"
        >
          <div className="flex items-center gap-2">
            {choice.contrast !== undefined && (
              <ResetButton
                label="Reset contrast to the preset"
                onClick={() => edit({ contrast: undefined })}
              />
            )}
            <Slider
              value={Math.round(painted.contrast * 100)}
              aria-label={`${title} contrast`}
              onChange={(value) => edit({ contrast: value / 100 })}
              min={0}
              max={100}
              step={1}
            />
          </div>
        </SettingsRow>

        <SettingsDivider />
        <SettingsRow
          {...search.translucentSidebar}
          description="Let the desktop show through the frame around the content"
        >
          <Toggle
            enabled={resolved.translucent}
            aria-label={`${title} translucent sidebar`}
            onChange={(translucent) => edit({ translucent })}
          />
        </SettingsRow>
      </div>
    </SettingsSection>
  );
}

/**
 * The installed families load on first open — the font API wants a user
 * gesture — so until then the list is the curated faces, plus the stored
 * family by name if it's none of them.
 */
function FontFamilySelect({ target }: { target: "ui" | "code" }) {
  const dispatch = useAppDispatch();
  const family = useAppSelector((s) =>
    target === "ui" ? s.appSettings.uiFontFamily : s.appSettings.codeFontFamily,
  );
  const [installed, setInstalled] = useState<string[]>([]);
  const curated = target === "ui" ? uiFontOptions(isMacDesktop) : CODE_FONT_OPTIONS;
  const options = fontFamilyOptions(curated, installed);
  if (!options.some((option) => option.value === family)) {
    options.push({ value: family, label: fontFamilyLabel(family, curated) });
  }
  return (
    <Select
      value={family}
      aria-label={target === "ui" ? "UI font" : "Code font"}
      options={options.map(({ value, label }) => ({ value, label }))}
      onOpenChange={(open) => {
        if (open) void loadInstalledFontFamilies().then(setInstalled);
      }}
      onChange={(next) => dispatch(setFontFamily({ target, family: next }))}
    />
  );
}

/**
 * Applied on release, not while dragging: the interface size rescales the whole
 * page — this row included — so a live update would slide the handle out from
 * under the cursor. The draft drives the readout during the drag.
 */
function InterfaceFontSizeSlider() {
  const dispatch = useAppDispatch();
  const stored = useAppSelector((s) => s.appSettings.interfaceFontSize);
  const [draft, setDraft] = useState(stored);
  const [syncedFrom, setSyncedFrom] = useState(stored);

  // Adjust during render rather than in an effect: keying the slider off
  // `stored` would remount it on every commit and drop keyboard focus mid-step.
  if (syncedFrom !== stored) {
    setSyncedFrom(stored);
    setDraft(stored);
  }

  return (
    <Slider
      value={draft}
      aria-label="Interface size"
      onChange={setDraft}
      onCommit={(next) => dispatch(setInterfaceFontSize(next))}
      min={MIN_INTERFACE_FONT_SIZE}
      max={MAX_INTERFACE_FONT_SIZE}
      step={1}
      formatValue={(size) => `${size}px`}
    />
  );
}

function CodeFontSizeSlider() {
  const dispatch = useAppDispatch();
  const value = useAppSelector((s) => s.appSettings.codeFontSize);

  return (
    <Slider
      value={value}
      aria-label="Code size"
      onChange={(next) => dispatch(setCodeFontSize(next))}
      min={MIN_CODE_FONT_SIZE}
      max={MAX_CODE_FONT_SIZE}
      step={1}
      formatValue={(size) => `${size}px`}
    />
  );
}

/**
 * Settings › Appearance: the colour mode, the app theme per appearance —
 * for every provider, or one provider's own (`lib/app-themes.ts`) — and the
 * app-wide tab style and fonts.
 */
export default function AppearanceSettings() {
  const dispatch = useAppDispatch();
  const glassEffects = useAppSelector((s) => s.appSettings.glassEffects === true);
  const tabStyle = useAppSelector((s) => s.appSettings.tabStyle);
  const navRailAutoHide = useAppSelector((s) => s.appSettings.navRailAutoHide === true);
  const isMobile = useIsMobile();
  const { dockIcon } = useCapabilities();
  const { spaces } = useActiveSpace();
  const { darkMode } = useDarkMode();
  const [scope, setScope] = useState(ALL_PROVIDERS);

  // The colors card opens on the appearance on screen and follows the mode
  // when it flips; a tab picked by hand stays until then.
  const onScreen: ThemeAppearance = darkMode ? "dark" : "light";
  const [appearance, setAppearance] = useState(onScreen);
  const [followedMode, setFollowedMode] = useState(onScreen);
  if (followedMode !== onScreen) {
    setFollowedMode(onScreen);
    setAppearance(onScreen);
  }

  const providers = spaces.flatMap((space) => {
    const descriptor = getProviderVariantById(space.providerId);
    return descriptor && descriptor.variant !== "history" ? [descriptor] : [];
  });
  // A provider whose space was hidden since drops back to the default scope.
  const provider = providers.find((p) => p.providerId === scope) ?? null;
  const scopeOptions = [
    { value: ALL_PROVIDERS, label: "All providers" },
    ...providers.map((p) => ({ value: p.providerId, label: p.label })),
  ];
  const selectedScope = provider ? scope : ALL_PROVIDERS;

  const handleModeChange = (value: ThemeValue) => {
    const labelMap = { light: "Light", system: "Auto", dark: "Dark" };
    toast.success(`Theme changed to ${labelMap[value]}`);
  };

  return (
    <SettingsPageShell title="Appearance">
      <SettingsSection title="Theme">
        <SettingsRow {...search.mode} description="Choose your preferred color mode">
          {isMobile ? (
            <ThemeSelect onChange={handleModeChange} />
          ) : (
            <ThemePicker onChange={handleModeChange} />
          )}
        </SettingsRow>
        {GLASS_EFFECTS_AVAILABLE && <>
          <SettingsDivider />
          <SettingsRow {...search.glassEffects} description="Adds highlights and background blur to interface surfaces">
            <Toggle enabled={glassEffects} aria-label="Glass effects" onChange={(enabled) => dispatch(setGlassEffects(enabled))} />
          </SettingsRow>
        </>}
        <SettingsDivider />
        <SettingsRow {...search.tabStyle}>
          <SegmentedTabs
            semantics="radiogroup"
            aria-label="Tab style"
            value={tabStyle}
            options={TAB_STYLE_OPTIONS}
            onChange={(style) => dispatch(setTabStyle(style))}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow {...search.navRailAutoHide} description="Show the rail only when the pointer reaches the left edge of the window">
          <Toggle
            enabled={navRailAutoHide}
            aria-label="Auto-hide navigation rail"
            onChange={(enabled) => dispatch(setNavRailAutoHide(enabled))}
          />
        </SettingsRow>
      </SettingsSection>

      <AppearanceCard
        appearance={appearance}
        onAppearanceChange={setAppearance}
        provider={provider}
        scopePicker={
          isMobile ? (
            <Select
              value={selectedScope}
              aria-label="Customize theme for"
              options={scopeOptions}
              onChange={setScope}
              size="s"
            />
          ) : (
            <SegmentedTabs
              value={selectedScope}
              onChange={setScope}
              options={scopeOptions}
              semantics="radiogroup"
              aria-label="Customize theme for"
              className={COLORS_TAB_LIST_CLASS}
              indicatorClassName={COLORS_TAB_INDICATOR_CLASS}
            />
          )
        }
      />

      <SettingsSection title="Fonts">
        <SettingsRow {...search.uiFont} description="Menus, labels, and messages">
          <FontFamilySelect target="ui" />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...search.codeFont}
          description="Diffs, file previews, code blocks, and the terminal"
        >
          <FontFamilySelect target="code" />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...search.interfaceSize}
          description="Scales the whole interface — text, spacing, and controls"
        >
          <InterfaceFontSizeSlider />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...search.codeSize}
          description="Size of diffs, file previews, and code blocks"
        >
          <CodeFontSizeSlider />
        </SettingsRow>
      </SettingsSection>
      {dockIcon && <AppIconPicker />}
    </SettingsPageShell>
  );
}
