import { GLASS_EFFECTS_AVAILABLE } from "@/lib/app-themes";
import { capabilities, isElectron } from "@/lib/platform";
import { getRuntimeOS } from "../../../../shared/runtime-platform";
import type { SettingsRouteId } from "../settings-sections";

function setting(searchId: string, title: string, keywords = "", isAvailable?: () => boolean) {
  return { searchId, title, keywords, isAvailable };
}

type SearchableSetting = ReturnType<typeof setting>;

// Every provider page has this section.
const textGeneration = setting("text-generation", "Text generation", "generate chat title commit message pull request PR model effort");

// Pages render these titles on the same row or section that owns the search ID.
export const SETTINGS_SEARCH = {
  general: {
    displayName: setting("display-name", "Display Name", "profile account name"),
    avatarUrl: setting("avatar-url", "Avatar URL", "profile photo picture upload"),
    runDetail: setting("run-detail", "Run Detail", "output tool calls steps"),
    preventSleep: setting("prevent-sleep", "Prevent Sleep", "keep awake", () => capabilities.preventSleep),
    dictationLanguage: setting("dictation-language", "Dictation Language", "microphone speech voice transcribe", () => capabilities.dictation),
    menuIcon: setting("menu-icon", getRuntimeOS() === "darwin" ? "Menu Bar Icon" : "Tray Icon", "system status", () => capabilities.windowChrome),
    updates: setting("software-updates", "Software Updates", "version installer download", () => capabilities.windowChrome),
  },
  appearance: {
    mode: setting("mode", "Mode", "theme light dark auto system"),
    glassEffects: setting("glass-effects", "Glass effects", "blur highlights", () => GLASS_EFFECTS_AVAILABLE),
    navRailAutoHide: setting("nav-rail-auto-hide", "Auto-hide navigation rail", "sidebar rail icons hide hover edge"),
    colors: setting("colors", "Colors", "theme palette preset"),
    accent: setting("accent", "Accent", "button link color"),
    background: setting("background", "Background", "color"),
    foreground: setting("foreground", "Foreground", "text color"),
    contrast: setting("contrast", "Contrast"),
    translucentSidebar: setting("translucent-sidebar", "Translucent sidebar", "transparent"),
    uiFont: setting("ui-font", "UI font", "typeface menus"),
    codeFont: setting("code-font", "Code font", "typeface terminal"),
    interfaceSize: setting("interface-size", "Interface Size", "font scale zoom"),
    codeSize: setting("code-size", "Code Size", "font scale diffs terminal"),
    dockIcon: setting("dock-icon", "Dock icon", "app icon", () => capabilities.dockIcon),
  },
  backends: {
    runOn: setting("run-on", "Run on", "switch server backend local remote", () => isElectron),
    addBackend: setting("add-backend", "Add a remote backend", "connect server SSH", () => isElectron),
  },
  notifications: {
    runComplete: setting("run-complete", "Run Complete", "finished alert"),
    toolApproval: setting("tool-approval", "Tool Approval", "permission alert"),
  },
  playbooks: {
    model: setting("condition-model", "Agent Condition model", "playbook provider decision"),
  },
  atlas: {
    autoTag: setting("automatic-tagging", "Automatic tagging", "bookmark tags"),
    provider: setting("provider", "Provider", "bookmarks"),
    model: setting("model", "Model", "bookmarks"),
  },
  git: {
    worktrees: setting("worktrees", "Worktrees", "isolated workspace branch"),
    commitInstructions: setting("commit-instructions", "Commit Instructions", "prompt message"),
    prInstructions: setting("pr-instructions", "PR Template Instructions", "pull request prompt"),
  },
  lens: {
    windowCapture: setting("window-capture", "Window Capture", "screenshot appshot"),
    shortcut: setting("shortcut", "Keyboard Shortcut", "hotkey"),
    screenRecording: setting("screen-recording", "Screen Recording", "permission"),
    accessibility: setting("accessibility", "Accessibility", "permission"),
  },
  claude: {
    permissions: setting("permission-mode", "Permission Mode", "tool approval"),
    outputStyle: setting("output-style", "Output Style", "writing response"),
    structuredOutput: setting("structured-output", "Structured Output", "JSON schema"),
    mcpServers: setting("mcp-servers", "MCP Servers", "tools", () => capabilities.revealInFolder),
    skills: setting("skills", "Skills", "", () => capabilities.revealInFolder),
    agents: setting("agents", "Agents", "subagents", () => capabilities.revealInFolder),
    slashCommands: setting("slash-commands", "Slash Commands", "", () => capabilities.revealInFolder),
    textGeneration,
  },
  codex: {
    connection: setting("connection", "Codex connection", "test CLI App Server account models diagnostics"),
    voice: setting("voice", "Voice", "realtime preview audio"),
    followUpSuggestions: setting("follow-up-suggestions", "Follow-up suggestions", "next prompt draft"),
    orbStyle: setting("orb-style", "Orb style", "voice animation"),
    orbColor: setting("orb-color", "Orb color", "voice palette"),
    memory: setting("memory", "Conversation memory", "saved memories"),
    hooks: setting("hooks", "Hooks"),
    approvalPolicy: setting("approval-policy", "Approval Policy", "ask confirmation"),
    permissions: setting("permissions", "Permissions", "sandbox permission profile"),
    networkAccess: setting("network-access", "Network Access", "internet sandbox"),
    webSearch: setting("web-search", "Web Search", "internet"),
    skipGitCheck: setting("skip-git-check", "Skip Git Check", "repository"),
    structuredOutput: setting("structured-output", "Structured Output", "JSON schema"),
    textGeneration,
  },
  cursor: {
    mode: setting("mode", "Mode", "agent run"),
    textGeneration,
  },
  opencode: {
    agent: setting("agent", "Agent", "session"),
    textGeneration,
  },
  antigravity: {
    permissions: setting("default-permission-mode", "Default permission mode", "tool approval"),
    textGeneration,
  },
  pi: {
    textGeneration,
  },
} satisfies Partial<Record<SettingsRouteId, Record<string, SearchableSetting>>>;

const SETTINGS_BY_SECTION: Partial<Record<SettingsRouteId, Record<string, SearchableSetting>>> =
  SETTINGS_SEARCH;

export function getSearchableSettings(sectionId: SettingsRouteId) {
  return Object.values(SETTINGS_BY_SECTION[sectionId] ?? {}).filter((item) => item.isAvailable?.() ?? true);
}
