import { lazy, type ComponentType, type ElementType } from "react";
import {
  Archive,
  Bell,
  Chart,
  Codex,
  Connect,
  Cursor,
  OpenCode,
  FolderGit,
  Keyboard,
  Personalize,
  Playbooks,
  Relay,
  Settings,
  Sun,
  View,
} from "@/components/ui/icons";
import { capabilities } from "@/lib/platform";
import { getProviderVariant } from "@/lib/provider-variants";
import { Claude, Globe } from "@/components/ui/icons/space";
import GeneralSettings from "./components/general";
import AppearanceSettings from "./components/appearance";
import GitSettings from "./components/git";
import { PlaceholderSection } from "./components/settings-layout";

const PersonalizationSettings = lazy(
  () => import("./components/personalization"),
);
const ConnectionsSettings = lazy(
  () => import("./components/connections/connections"),
);
const ClaudeSettings = lazy(() => import("./components/claude"));
const CodexSettings = lazy(() => import("./components/codex"));
// The Codex settings section renders the shared ProviderPlugins component with
// its default (codex) provider.
const CodexPlugins = lazy(() => import("./components/provider-plugins"));
const CursorSettings = lazy(() => import("./components/cursor"));
const AntigravitySettings = lazy(() => import("./components/antigravity"));
const OpenCodeSettings = lazy(() => import("./components/opencode"));
const LensSettings = lazy(() => import("./components/lens"));
const KeyboardShortcutsSettings = lazy(
  () => import("./components/keyboard-shortcuts"),
);
const NotificationsSettings = lazy(
  () => import("./components/notifications"),
);
const PlaybookSettings = lazy(() => import("./components/playbooks"));
const AtlasSettings = lazy(() => import("./components/atlas"));
const ProjectsSettings = lazy(() => import("./components/projects"));
const ArchiveSettings = lazy(() => import("./components/archive"));
const BackendsSettings = lazy(() => import("@/features/relay/components/backends"));
const DashboardPage = lazy(
  () => import("@/features/stats/components/dashboard-page"),
);

const SchedulesSettings = () => <PlaceholderSection title="Schedules" />;
const SecuritySettings = () => <PlaceholderSection title="Security" />;
const antigravity = getProviderVariant("antigravity");

export type SettingsRouteId =
  | "general"
  | "appearance"
  | "playbooks"
  | "atlas"
  | "lens"
  | "shortcuts"
  | "notifications"
  | "personalization"
  | "connections"
  | "schedules"
  | "security"
  | "claude"
  | "git"
  | "projects"
  | "codex"
  | "codex-plugins"
  | "cursor"
  | "opencode"
  | "antigravity"
  | "backends"
  | "archive"
  | "dashboard";

const SETTINGS_NAV_GROUP_LABELS = {
  app: "App",
  features: "Features",
  providers: "Providers",
};

type SettingsNavGroup = keyof typeof SETTINGS_NAV_GROUP_LABELS;

export type SettingsSection = {
  id: SettingsRouteId;
  label: string;
  icon?: ElementType;
  showInNav?: boolean;
  navGroup?: SettingsNavGroup;
  activeIds?: SettingsRouteId[];
  Component: ComponentType;
};

export type SettingsNavItem = {
  id: SettingsRouteId;
  label: string;
  icon: ElementType | null;
  activeIds?: SettingsRouteId[];
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "general", label: "General", icon: Settings, showInNav: true, navGroup: "app", Component: GeneralSettings },
  { id: "personalization", label: "Profile", icon: Personalize, showInNav: true, navGroup: "app", Component: PersonalizationSettings },
  { id: "appearance", label: "Appearance", icon: Sun, showInNav: true, navGroup: "app", Component: AppearanceSettings },
  { id: "backends", label: "Connect", icon: Relay, showInNav: true, navGroup: "app", Component: BackendsSettings },
  { id: "playbooks", label: "Playbooks", icon: Playbooks, showInNav: true, navGroup: "features", Component: PlaybookSettings },
  { id: "atlas", label: "Atlas", icon: Globe, showInNav: true, navGroup: "features", Component: AtlasSettings },
  { id: "notifications", label: "Notifications", icon: Bell, showInNav: capabilities.nativeNotifications, navGroup: "app", Component: NotificationsSettings },
  { id: "git", label: "Git", icon: FolderGit, showInNav: true, navGroup: "features", Component: GitSettings },
  { id: "lens", label: "Lens", icon: View, showInNav: capabilities.appshots, navGroup: "features", Component: LensSettings },
  { id: "shortcuts", label: "Keyboard Shortcuts", icon: Keyboard, showInNav: capabilities.windowChrome, navGroup: "app", Component: KeyboardShortcutsSettings },
  // Hidden for now: connections are managed from the /tasks sidebar. The section
  // stays registered (its modals are shared), but Settings.tsx redirects it away.
  { id: "connections", label: "Connections", icon: Connect, showInNav: false, Component: ConnectionsSettings },
  { id: "dashboard", label: "Dashboard", icon: Chart, showInNav: true, navGroup: "features", Component: DashboardPage },
  { id: "archive", label: "Archive", icon: Archive, showInNav: true, navGroup: "features", Component: ArchiveSettings },

  { id: "claude", label: "Claude", icon: Claude, showInNav: true, navGroup: "providers", Component: ClaudeSettings },
  {
    id: "codex",
    label: "Codex",
    icon: Codex,
    showInNav: true,
    navGroup: "providers",
    activeIds: ["codex", "codex-plugins"],
    Component: CodexSettings,
  },
  { id: "cursor", label: "Cursor", icon: Cursor, showInNav: true, navGroup: "providers", Component: CursorSettings },
  { id: "opencode", label: "OpenCode", icon: OpenCode, showInNav: true, navGroup: "providers", Component: OpenCodeSettings },
  { id: "antigravity", label: antigravity.label, icon: antigravity.icon, showInNav: true, navGroup: "providers", Component: AntigravitySettings },

  { id: "schedules", label: "Schedules", Component: SchedulesSettings },
  { id: "security", label: "Security", Component: SecuritySettings },
  { id: "projects", label: "Projects", Component: ProjectsSettings },
  { id: "codex-plugins", label: "Codex Plugins", Component: CodexPlugins },
];

const SECTION_BY_ID = new Map<SettingsRouteId, SettingsSection>(
  SETTINGS_SECTIONS.map((section) => [section.id, section]),
);

const toNavItem = (section: SettingsSection): SettingsNavItem => ({
  id: section.id,
  label: section.label,
  icon: section.icon ?? null,
  activeIds: section.activeIds,
});

const visibleNavSections = SETTINGS_SECTIONS.filter((section) => section.showInNav);
const navItemsIn = (group: string) =>
  visibleNavSections.filter((section) => section.navGroup === group).map(toNavItem);

export const SETTINGS_NAV_GROUPS = Object.entries(SETTINGS_NAV_GROUP_LABELS)
  .map(([id, label]) => ({
    id,
    label,
    items: navItemsIn(id),
  }))
  .filter((group) => group.items.length > 0);

export const SETTINGS_MAIN_NAV_ITEMS: readonly SettingsNavItem[] =
  visibleNavSections.filter((section) => section.navGroup !== "providers").map(toNavItem);

export const SETTINGS_PROVIDER_NAV_ITEMS: readonly SettingsNavItem[] =
  navItemsIn("providers");

const SETTINGS_ROUTE_ID_SET = new Set<string>(
  SETTINGS_SECTIONS.map((section) => section.id),
);

export function isSettingsRouteId(value: string | null): value is SettingsRouteId {
  return value !== null && SETTINGS_ROUTE_ID_SET.has(value);
}

export function getSettingsRouteId(value: string | null): SettingsRouteId {
  return isSettingsRouteId(value) ? value : "general";
}

export function getSettingsSection(id: SettingsRouteId): SettingsSection {
  return SECTION_BY_ID.get(id) ?? SECTION_BY_ID.get("general")!;
}

export function isSettingsNavItemActive(
  item: SettingsNavItem,
  activeSection: SettingsRouteId | null,
) {
  return activeSection
    ? (item.activeIds ?? [item.id]).includes(activeSection)
    : false;
}
