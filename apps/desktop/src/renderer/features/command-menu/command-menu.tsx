import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useLocation, useNavigate } from "react-router-dom";
import { Command } from "cmdk";
import fuzzysort from "fuzzysort";
import type { GlobalSearchResult } from "@mains/contracts/search";
import type { AtlasItem, AtlasKind } from "@mains/contracts/atlas";
import { LEGACY_COPILOT_PROVIDER_ID, SUPPORTED_PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { MODE_IDS, providerModes } from "@mains/contracts/modes";
import {
  AssistantSteps,
  Attach,
  Bash,
  Chat,
  Clipboard,
  Clone,
  Connect,
  Document,
  Enter,
  MainsStroke,
  Page,
  Picture,
  Playbooks,
  Plus,
  ProjectFolder,
  Quit,
  Search,
  Settings,
  SidebarClose,
  Sparkles,
  Sun,
} from "@/components/ui/icons";
import { Clock as PulseClock, Globe, Star } from "@/components/ui/icons/space";
import { Button, Modal, toast } from "@/components/ui";
import { iconBadgeClass, parseIcon, type IconComponent } from "@/lib/icon-registry";
import { renderMenuPng } from "@/lib/menu-png";
import {
  useGetAccountQuery,
  useGetRunArtifactsQuery,
  useGlobalSearchQuery,
  useListArchivedWorkspacesQuery,
  useListCollectionsQuery,
  useListProjectsQuery,
  useListWorkspacesQuery,
} from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setSidebarCollapsed } from "@/lib/redux/slices/appSettingsSlice";
import { pinCommandMenuItem, unpinCommandMenuItem, type CommandMenuPin } from "@/lib/redux/slices/commandMenuPinsSlice";
import { getTransport } from "@/lib/transport";
import { ClosedProjectFolder } from "@/components/layout/sidebar/project-icon";
import { TerminalActionsContext } from "@/components/layout/split/terminal-actions";
import { isElectron, useCapabilities } from "@/lib/platform";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useDocumentViewer } from "@/hooks/use-document-viewer";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { useOpenLink } from "@/hooks/use-open-link";
import { useOpenAtlasPage } from "@/features/atlas/hooks/use-open-atlas-page";
import { assistantChatHref } from "@/features/assistants/lib/assistant-navigation";
import { playbookHref } from "@/features/playbooks/lib/navigation";
import { getCurrentChatDraft, useCurrentChatDraft } from "@/features/workspace/hooks/use-current-chat-draft";
import { selectSessionRunId } from "@/features/workspace/components/session-panel/select-session-run";
import { requestVisualizationFollowUp } from "@/features/workspace/lib/visualization-bridge";
import { MODE_CONFIGS } from "@/lib/mode-config";
import { classifyDocType } from "@/lib/document-viewer";
import { getProviderVariantById, type ProviderVariantDescriptor } from "@/lib/provider-variants";
import {
  SETTINGS_MAIN_NAV_ITEMS,
  SETTINGS_PROVIDER_NAV_ITEMS,
} from "@/features/settings/settings-sections";
import { useChatActivity } from "./use-chat-activity";
import { useCommandNavigation } from "./use-command-navigation";
import {
  OPEN_COMMAND_MENU_EVENT,
  getCommandMenuOpen,
  requestCommandMenuQuickAction,
  setCommandMenuOpen,
  subscribeCommandMenuOpen,
} from "./command-menu-bridge";
import { MODE_ICONS } from "@/lib/mode-icons";
import { useKeyboardShortcut, useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { useNativeCommandMenu, type CommandMenuQuery } from "./use-native-command-menu";
import type { NativeCommandMenuItemAction, NativeCommandMenuRow, NativeCommandMenuSnapshot, NativeCommandMenuStatus, NativeCommandMenuTone } from "../../../shared/native-command-menu";
import { resolvePinnedRecord, searchRecordPin } from "./command-menu-pins";
import { atlasDraftAddition, readAtlasSearchResult } from "./command-menu-atlas";
import { getRuntimeOS } from "../../../shared/runtime-platform";

const COMMAND_SURFACE = "glass-card  ";

type IconTone = NativeCommandMenuTone;

const nativeSymbols = new Map<IconComponent, string>([
  [Chat, "bubble.left"], [PulseClock, "clock"], [Connect, "link"], [Document, "doc.text"],
  [Plus, "plus"], [ClosedProjectFolder, "folder"], [ProjectFolder, "folder"], [Clone, "tray.and.arrow.down"],
  [Quit, "power"], [Sparkles, "sparkles"], [Sun, "sun.max"], [Bash, "terminal"],
  [MODE_ICONS.developer, "chevron.left.forwardslash.chevron.right"],
  [MODE_ICONS.work, "briefcase"],
  [AssistantSteps, "person.crop.circle"], [Page, "doc.richtext"], [Picture, "photo"],
  [Playbooks, "point.3.connected.trianglepath.dotted"],
  [Globe, "globe"], [SidebarClose, "sidebar.left"],
]);

const RECORD_GROUPS = [
  ["workspace", "Workspaces"], ["run", "Chats"], ["document", "Documents"],
  ["atlas", "Atlas"], ["mate", "Mates"], ["playbook", "Playbooks"],
] as const;
const RECORD_ICONS = { workspace: ProjectFolder, run: Chat, document: Document, atlas: Page, mate: AssistantSteps, playbook: Playbooks };
const RECORD_LABELS = { workspace: "Workspace", run: "Chat", document: "Document", atlas: "Atlas", mate: "Mate", playbook: "Playbook" };
const ATLAS_ICONS: Record<AtlasKind, IconComponent> = { page: Page, file: Document, image: Picture, bookmark: Connect };
const ATLAS_LABELS: Record<AtlasKind, string> = { page: "Atlas page", file: "Atlas document", image: "Atlas image", bookmark: "Atlas bookmark" };
const AtlasImagePreview = lazy(() => import("@/features/atlas/components/atlas-image-preview")
  .then(({ AtlasImagePreview }) => ({ default: AtlasImagePreview })));

const NO_PINS: CommandMenuPin[] = [];
const FAVORITES_HEADING = "Favorites";
const FilledStar: IconComponent = (props) => <Star {...props} filled />;
const ACTION_KEY = getRuntimeOS() === "darwin" ? "Command+K" : "Control+K";
const ACTION_MODIFIER = ACTION_KEY === "Command+K" ? "⌘" : "Ctrl";
const DOCK_BUTTON = "flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-xs font-medium enabled:hover:bg-primary-950/6 dark:enabled:hover:bg-primary/8";
const PROJECT_EMOJI_BADGE = "bg-primary-600 dark:bg-primary-700";

const COMMAND_MENU_ICONS = {
  "command:pulse": PulseClock,
  "command:atlas": Globe,
  "command:mates": AssistantSteps,
  "command:toggle-sidebar": SidebarClose,
  "command:terminal": Bash,
  "command:mode:developer": MODE_ICONS.developer,
  "command:mode:work": MODE_ICONS.work,
  "command:mode:chat": MODE_ICONS.chat,
  "quick:new-chat": Chat,
  "quick:clone-project": Clone,
  "quick:create-code-project": ClosedProjectFolder,
  "quick:create-collection-project": ClosedProjectFolder,
  "copy-title": Clipboard,
};

const SETTINGS_MENU_ITEMS = [
  ...SETTINGS_MAIN_NAV_ITEMS.map((section) => ({ section, meta: "Settings" })),
  ...SETTINGS_PROVIDER_NAV_ITEMS.map((section) => ({ section, meta: "Provider settings" })),
].map(({ section, meta }) => ({
  id: `settings:${section.id}`,
  sectionId: section.id,
  title: section.label,
  keywords: `settings preferences ${section.id} ${section.label} ${meta} ayarlar`,
  icon: section.icon ?? Settings,
  meta,
}));

async function renderCommandMenuIcon(icon: ReactNode) {
  try {
    const svg = renderToStaticMarkup(icon);
    return await renderMenuPng("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  } catch {
    return undefined;
  }
}

let logo: Promise<string | undefined> | undefined;
function getCommandMenuLogo() {
  return logo ??= renderCommandMenuIcon(<MainsStroke />);
}

interface NativeMenuImages {
  chatIcon: string | undefined;
  providerBadges: ReadonlyMap<string, string | undefined>;
  icons: ReadonlyMap<string, string | undefined>;
}

let nativeMenuImages: Promise<NativeMenuImages> | undefined;

function ProviderBadge({ provider, color = `var(${provider.brandColorToken})`, size = 24 }: {
  provider: ProviderVariantDescriptor;
  color?: string;
  size?: number;
}) {
  const Icon = provider.accentIcon ?? provider.icon;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width={size} height={size}
      className="shrink-0" role="img" aria-label={provider.label} style={{ color }}>
      <title>{provider.label}</title>
      <rect width={24} height={24} rx={7} fill="currentColor" fillOpacity={0.16} />
      <Icon x={5} y={5} width={14} height={14} aria-hidden="true" />
    </svg>
  );
}

function getNativeMenuImages() {
  if (nativeMenuImages) return nativeMenuImages;
  const styles = getComputedStyle(document.documentElement);
  const providers = [...SUPPORTED_PROVIDER_IDS, LEGACY_COPILOT_PROVIDER_ID];
  const badges = Promise.all(providers.map(async (id) => {
    const provider = getProviderVariantById(id);
    const color = provider && styles.getPropertyValue(provider.brandColorToken).trim();
    if (!provider || !color) return [id, undefined] as const;
    return [id, await renderCommandMenuIcon(<ProviderBadge provider={provider} color={color} size={64} />)] as const;
  }));
  const menuIcons = [
    ...SETTINGS_MENU_ITEMS.map(({ id, icon }) => [id, icon] as const),
    ...Object.entries(COMMAND_MENU_ICONS),
  ];
  const chatIcon = renderCommandMenuIcon(<Chat width={64} height={64} />);
  const glyphs = Promise.all(menuIcons.map(async ([id, Icon]) => (
    [id, await (Icon === Chat ? chatIcon : renderCommandMenuIcon(<Icon width={64} height={64} />))] as const
  )));
  nativeMenuImages = Promise.all([badges, glyphs, chatIcon]).then(([providerBadges, icons, chatIcon]) => ({
    chatIcon,
    providerBadges: new Map(providerBadges),
    icons: new Map(icons),
  }));
  return nativeMenuImages;
}

function renderProjectBadges(icons: ReadonlySet<string>) {
  // Resolve the same palette classes used by the web badge before rasterizing for AppKit.
  const probe = document.createElement("span");
  probe.hidden = true;
  document.body.append(probe);
  try {
    return Promise.all(Array.from(icons, async (stored) => {
      const parsed = parseIcon(stored);
      probe.className = parsed.type === "icon" ? iconBadgeClass(parsed.color) : PROJECT_EMOJI_BADGE;
      const { color, backgroundColor } = getComputedStyle(probe);
      const png = await renderCommandMenuIcon(
        <svg xmlns="http://www.w3.org/2000/svg" width={64} height={64} viewBox="0 0 24 24" style={{ color }}>
          <rect width={24} height={24} rx={7} fill={backgroundColor} />
          {parsed.type === "icon" ? <parsed.value x={5} y={5} width={14} height={14} /> : (
            <text x={12} y={12} dominantBaseline="central" textAnchor="middle" fontSize={12} fill="currentColor"
              fontFamily="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif">{parsed.value}</text>
          )}
        </svg>,
      );
      return [stored, png] as const;
    })).then((badges) => new Map(badges));
  } finally {
    probe.remove();
  }
}

interface MenuItemModel {
  id: string;
  title: string;
  subtitle?: string | null;
  detail?: string | null;
  keywords?: string;
  group?: GlobalSearchResult["kind"];
  icon: IconComponent;
  iconTone?: IconTone;
  provider?: ProviderVariantDescriptor;
  projectIcon?: string;
  meta?: string;
  status?: NativeCommandMenuStatus;
  shortcut?: string;
  pin?: CommandMenuPin;
  path?: string | null;
  atlas?: { id: string; kind: AtlasKind };
  onSelect: () => unknown | Promise<unknown>;
}

interface ItemAction extends NativeCommandMenuItemAction {
  icon: IconComponent;
  run: () => unknown;
}

const ICON_TONE_CLASSES: Record<IconTone, string> = {
  neutral: "bg-primary-600 text-primary-50 dark:bg-primary-800",
  blue: "bg-sky-600 text-primary-50 dark:bg-sky-700",
  purple: "bg-rose-600 text-primary-50 dark:bg-rose-500",
  amber: "bg-amber-600 text-primary-50 dark:bg-amber-500",
};

const STATUS_CLASSES: Record<NativeCommandMenuStatus, string> = {
  waiting: "text-amber-600 dark:text-amber-400",
  running: "text-sky-600 dark:text-sky-400",
  failed: "text-danger",
};

interface PendingDocument {
  runId: string;
  path: string;
  fileName: string;
  docType: NonNullable<ReturnType<typeof classifyDocType>>;
}

function useDebouncedValue(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [delay, value]);
  return debounced;
}

function fuzzyFilter(
  items: MenuItemModel[],
  query: string,
  limit = 12,
): MenuItemModel[] {
  const trimmed = query.trim();
  if (!trimmed) return items.slice(0, limit);
  return fuzzysort
    .go(trimmed, items, {
      keys: ["title", "subtitle", "keywords"],
      threshold: 0.18,
      limit,
    })
    .map((result) => result.obj);
}

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function Keycap({ children }: { children: ReactNode }) {
  return (
    <kbd className="flex h-5 min-w-5 items-center justify-center rounded-md glass-button px-1.5 font-sans text-xxs font-medium text-primary-700   dark:text-primary-200 ">
      {children}
    </kbd>
  );
}

function DockKeycap({ children }: { children: string }) {
  return (
    <kbd
      aria-hidden="true"
      className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-[5px] border border-primary-950/20 px-0.5 font-sans text-[10px] font-semibold text-primary-600 dark:border-primary/20 dark:text-primary-400"
    >
      {children}
    </kbd>
  );
}

function MenuIcon({ item }: { item: MenuItemModel }) {
  if (item.provider) return <ProviderBadge provider={item.provider} />;

  if (item.projectIcon) {
    const parsed = parseIcon(item.projectIcon);
    if (parsed.type === "icon") {
      const ProjectIcon = parsed.value;
      return (
        <span
          className={`flex size-6 shrink-0 items-center justify-center rounded-lg ${iconBadgeClass(parsed.color)}`}
        >
          <ProjectIcon className="size-3.5" />
        </span>
      );
    }

    return (
      <span className={`flex size-6 shrink-0 items-center justify-center rounded-lg text-xs leading-none ${PROJECT_EMOJI_BADGE}`}>
        {parsed.value}
      </span>
    );
  }

  const Icon = item.icon;
  return (
    <span
      className={`flex size-6 shrink-0 items-center justify-center rounded-lg ${ICON_TONE_CLASSES[item.iconTone ?? "neutral"]}`}
    >
      <Icon className="size-3.5" />
    </span>
  );
}

function MenuRow({ item, onPick }: { item: MenuItemModel; onPick?: (id: string) => void }) {
  return (
    <Command.Item
      value={item.id}
      onSelect={() => void item.onSelect()}
      onClickCapture={onPick ? event => {
        event.stopPropagation();
        onPick(item.id);
      } : undefined}
      onDoubleClick={onPick ? () => void item.onSelect() : undefined}
      className={`group flex cursor-default select-none items-center gap-3 rounded-xl py-1 text-primary-800 outline-none data-[selected=false]:hover:bg-primary-950/4 data-[selected=true]:bg-primary-950/10 dark:text-primary-100 dark:data-[selected=false]:hover:bg-primary/4 dark:data-[selected=true]:bg-primary/10 ${onPick ? "mx-1 min-h-10 px-2" : "mx-1.5 min-h-9 px-2.5"}`}
    >
      <MenuIcon item={item} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-s font-medium tracking-[-0.01em]">
            {item.title}
          </span>
          {item.subtitle && (
            <span className="truncate text-xs text-primary-500 dark:text-primary-400">
              {item.subtitle}
            </span>
          )}
        </span>
        {item.detail && (
          <span className="mt-0.5 block truncate text-xs text-primary-500 dark:text-primary-400">
            {item.detail}
          </span>
        )}
      </span>
      {item.meta && (
        <span className={`flex max-w-32 shrink-0 items-center gap-1.5 text-xxs ${
          item.status ? STATUS_CLASSES[item.status] : "text-primary-400 dark:text-primary-500"
        }`}>
          {(item.status === "waiting" || item.status === "running") && (
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full border border-current ${item.status === "waiting" ? "bg-current" : ""}`}
            />
          )}
          <span className="truncate">{item.meta}</span>
        </span>
      )}
      {item.shortcut && (
        <span className="ml-1 flex shrink-0 items-center gap-1 opacity-75">
          <Keycap>{item.shortcut}</Keycap>
        </span>
      )}
      <Enter className="hidden size-3.5 shrink-0 text-primary-400 group-data-[selected=true]:block" />
    </Command.Item>
  );
}

function MenuGroup({
  heading,
  items,
  onPick,
}: {
  heading: string;
  items: MenuItemModel[];
  onPick?: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <Command.Group
      heading={heading}
      className="pb-1.5 **:[[cmdk-group-heading]]:px-3.5 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:text-xxs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-primary-400 dark:**:[[cmdk-group-heading]]:text-primary-500"
    >
      <div className="space-y-1">
      {items.map((item) => (
        <MenuRow key={item.id} item={item} onPick={onPick} />
      ))}
      </div>
    </Command.Group>
  );
}

export function CommandMenu({ onToggleSidebar }: { onToggleSidebar?: () => void }) {
  const open = useSyncExternalStore(
    subscribeCommandMenuOpen,
    getCommandMenuOpen,
  );
  const [{ text: query, revision }, setQuery] = useState<CommandMenuQuery>({ text: "", revision: 0 });
  const [selectedResult, setSelectedResult] = useState("");
  const [actionTarget, setActionTarget] = useState<string>();
  const [selectedAction, setSelectedAction] = useState("open");
  const [pendingDocument, setPendingDocument] =
    useState<PendingDocument | null>(null);
  const [atlasImage, setAtlasImage] = useState<{ item: AtlasItem; viewKey: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const documentViewer = useDocumentViewer();
  const closeAppPanel = useMcpAppPanel()?.close;
  const openAtlasPage = useOpenAtlasPage();
  const openLink = useOpenLink();
  const chatDraft = useCurrentChatDraft();
  const { nativeDialogs, macWindowChrome } = useCapabilities();
  const [nativeImages, setNativeImages] = useState<NativeMenuImages>();
  useEffect(() => {
    if (!open || !macWindowChrome || !window.api?.app?.commandMenu) return;
    let active = true;
    void getNativeMenuImages().then((images) => {
      if (active) setNativeImages(images);
    });
    return () => { active = false; };
  }, [macWindowChrome, open]);
  const { darkMode, toggleDarkMode } = useDarkMode();
  const { activeSpace, spaces } = useActiveSpace();
  const mode = activeSpace?.mode ?? "developer";
  const { newChat, openRun, jumpToRun, openWorkspace, switchMode } =
    useCommandNavigation();
  const sessionRunId = useAppSelector((state) =>
    selectSessionRunId(state.workspace),
  );
  const terminal = useContext(TerminalActionsContext);
  const { currentData: account } = useGetAccountQuery();
  const accountId = account?.id;
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const pinOwner = accountId ? JSON.stringify([backendId ?? "local", accountId]) : null;
  const pins = useAppSelector(state => pinOwner ? state.commandMenuPins?.byOwner[pinOwner] ?? NO_PINS : NO_PINS);
  const viewKey = JSON.stringify([pinOwner, location.key]);
  const scope = useRef<{ viewKey: string } | null>(null);
  useLayoutEffect(() => {
    scope.current = { viewKey };
    return () => { scope.current = null; };
  }, [viewKey]);
  const image = atlasImage?.viewKey === viewKey ? atlasImage.item : null;
  if (atlasImage && !image) setAtlasImage(null);
  const captureScope = useCallback(() => {
    const owner = scope.current;
    const transport = getTransport();
    return () => !!owner && scope.current === owner && getTransport() === transport;
  }, []);
  const activity = useChatActivity(open);
  const { currentData: workspaces } = useListWorkspacesQuery(undefined, { skip: !open });
  const { currentData: archivedWorkspaces } = useListArchivedWorkspacesQuery(undefined, {
    skip: !open || !workspaces || !activity.some(({ run }) =>
      run.workspaceId && !workspaces.some((workspace) => workspace.id === run.workspaceId)),
  });
  const { currentData: projects } = useListProjectsQuery(undefined, {
    skip: !open || mode !== "developer",
  });
  const { currentData: collections } = useListCollectionsQuery(
    { accountId: accountId ?? "", includeArchived: true },
    { skip: !open || !accountId || (mode === "developer" && !activity.some(({ run }) => run.collectionId)) },
  );
  const { data: runArtifacts = [] } = useGetRunArtifactsQuery(
    sessionRunId ?? "",
    { skip: !open || !sessionRunId },
  );

  const debouncedQuery = useDebouncedValue(query.trim(), 90);
  const waitingForQuery = query.trim().length >= 2 && query.trim() !== debouncedQuery;
  const shouldSearchRecords = open && debouncedQuery.length >= 2 && query.trim() === debouncedQuery;
  const {
    currentData: searchResults = [],
    isFetching: isFetchingRecords,
    isError: isSearchError,
  } = useGlobalSearchQuery(
    {
      query: debouncedQuery,
      accountId: account?.id,
      limitPerKind: 10,
    },
    { skip: !shouldSearchRecords },
  );
  const isFetching = waitingForQuery || (shouldSearchRecords && isFetchingRecords);

  const close = useCallback(() => setCommandMenuOpen(false), []);
  useLayoutEffect(() => () => close(), [pinOwner, activeSpace?.id, location.key, close]);
  const openMenu = useCallback(() => {
    if (getCommandMenuOpen()) return;
    setQuery({ text: "", revision: 0 });
    setSelectedResult("");
    setActionTarget(undefined);
    setCommandMenuOpen(true);
  }, []);
  const toggleMenu = useCallback(() => {
    if (open) close();
    else openMenu();
  }, [close, open, openMenu]);
  const runAndClose = useCallback(
    (action: () => unknown | Promise<unknown>) => async () => {
      close();
      await action();
    },
    [close],
  );

  const commandMenuBinding = useKeyboardShortcutBinding("app.commandMenu");
  useKeyboardShortcut("app.commandMenu", toggleMenu, {
    enabled: !open || commandMenuBinding !== ACTION_KEY,
    allowInEditable: true,
  });

  useEffect(() => {
    window.addEventListener(OPEN_COMMAND_MENU_EVENT, openMenu);
    return () => {
      window.removeEventListener(OPEN_COMMAND_MENU_EVENT, openMenu);
      setCommandMenuOpen(false);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!pendingDocument || sessionRunId !== pendingDocument.runId) return;
    const frame = requestAnimationFrame(() => {
      documentViewer.open({
        path: pendingDocument.path,
        fileName: pendingDocument.fileName,
        docType: pendingDocument.docType,
      });
      setPendingDocument(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [documentViewer, pendingDocument, sessionRunId]);

  const commands = useMemo<MenuItemModel[]>(() => {
    const items: MenuItemModel[] = [
      {
        id: "command:pulse",
        title: "Open Pulse",
        subtitle: "Automations",
        keywords: "pulse automation schedule suggestion",
        icon: COMMAND_MENU_ICONS["command:pulse"],
        onSelect: runAndClose(() => navigate("/pulse")),
      },
      {
        id: "command:atlas",
        title: "Open Atlas",
        keywords: "atlas library pages files documents kütüphane",
        icon: COMMAND_MENU_ICONS["command:atlas"],
        onSelect: runAndClose(() => {
          closeAppPanel?.();
          dispatch(setSidebarCollapsed(false));
          return navigate("/atlas");
        }),
      },
      {
        id: "command:mates",
        title: "Open Mates",
        keywords: "mates assistants agents asistan",
        icon: COMMAND_MENU_ICONS["command:mates"],
        onSelect: runAndClose(() => {
          closeAppPanel?.();
          return navigate("/assistants");
        }),
      },
      {
        id: "command:theme",
        title: darkMode
          ? "Switch to light appearance"
          : "Switch to dark appearance",
        keywords: "theme appearance light dark theme",
        icon: Sun,
        onSelect: runAndClose(toggleDarkMode),
      },
    ];

    if (onToggleSidebar) {
      items.push({
        id: "command:toggle-sidebar",
        title: "Toggle Sidebar",
        keywords: "sidebar toggle show hide kenar çubuğu",
        icon: COMMAND_MENU_ICONS["command:toggle-sidebar"],
        onSelect: runAndClose(onToggleSidebar),
      });
    }

    if (terminal) {
      items.push({
        id: "command:terminal",
        title: terminal.isOpen ? "Hide terminal" : "Open terminal",
        keywords: "terminal shell console toggle",
        icon: COMMAND_MENU_ICONS["command:terminal"],
        onSelect: runAndClose(terminal.toggle),
      });
    }

    if (activeSpace) {
      for (const targetMode of MODE_IDS) {
        if (!(spaces ?? [activeSpace]).some((space) => providerModes(space.providerId).includes(targetMode))) continue;
        if (targetMode === activeSpace.mode) continue;
        const config = MODE_CONFIGS[targetMode];
        items.push({
          id: `command:mode:${targetMode}`,
          title: `Switch to ${config.label}`,
          subtitle: config.description,
          keywords: `mode ${targetMode} ${config.label}`,
          icon: MODE_ICONS[targetMode],
          onSelect: runAndClose(() => switchMode(targetMode)),
        });
      }
    }

    if (isElectron) {
      items.push({
        id: "command:quit",
        title: "Quit Mains",
        keywords: "quit exit close mains çıkış kapat",
        icon: Quit,
        meta: "Application",
        shortcut: "⌘ Q",
        onSelect: runAndClose(() => window.api.app.quit()),
      });
    }
    return items;
  }, [activeSpace, spaces, terminal, darkMode, navigate, runAndClose, switchMode, toggleDarkMode, closeAppPanel, dispatch, onToggleSidebar]);

  const quickActions = useMemo<MenuItemModel[]>(() => {
    const items: MenuItemModel[] = [];
    if (activeSpace?.providerId !== LEGACY_COPILOT_PROVIDER_ID) {
      items.push({
        id: "quick:new-chat",
        title: "New chat",
        subtitle: MODE_CONFIGS[mode].label,
        keywords: "new conversation chat run sohbet yeni",
        icon: COMMAND_MENU_ICONS["quick:new-chat"],
        iconTone: "blue",
        onSelect: runAndClose(newChat),
      });
    }

    if (mode === "developer") {
      if (nativeDialogs) {
        items.push({
          id: "quick:add-local-project",
          title: "Add project from local",
          keywords: "add open local folder repository project ekle klasör",
          icon: Plus,
          onSelect: runAndClose(() =>
            requestCommandMenuQuickAction("add-project-from-local"),
          ),
        });
      }
      items.push(
        {
          id: "quick:clone-project",
          title: "Clone from URL",
          keywords: "clone git url repository project remote",
          icon: COMMAND_MENU_ICONS["quick:clone-project"],
          iconTone: "purple",
          onSelect: runAndClose(() =>
            requestCommandMenuQuickAction("clone-project-from-url"),
          ),
        },
        {
          id: "quick:create-code-project",
          title: "Create new project",
          keywords: "create init repository project new yeni proje",
          icon: COMMAND_MENU_ICONS["quick:create-code-project"],
          iconTone: "blue",
          onSelect: runAndClose(() =>
            requestCommandMenuQuickAction("create-code-project"),
          ),
        },
      );
    } else {
      items.push({
        id: "quick:create-collection-project",
        title: "Create new project",
        keywords: "create collection project new yeni proje",
        icon: COMMAND_MENU_ICONS["quick:create-collection-project"],
        iconTone: "blue",
        onSelect: runAndClose(() =>
          requestCommandMenuQuickAction("create-collection-project"),
        ),
      });
    }

    return items;
  }, [activeSpace, mode, nativeDialogs, newChat, runAndClose]);

  const settingsItems = useMemo<MenuItemModel[]>(
    () => SETTINGS_MENU_ITEMS.map(({ sectionId, ...item }) => ({
      ...item,
      onSelect: runAndClose(() => navigate(`/settings?section=${sectionId}`)),
    })),
    [navigate, runAndClose],
  );

  const projectSettingsItems = useMemo<MenuItemModel[]>(() => {
    if (mode === "developer") {
      return projects?.map((project) => ({
        id: `settings:project:${project.id}`,
        title: project.name,
        keywords: `project workspace repository settings ${project.name} ${project.rootPath}`,
        icon: ProjectFolder,
        projectIcon: project.icon ?? undefined,
        iconTone: "blue",
        meta: "Project settings",
        onSelect: runAndClose(() =>
          navigate(
            `/settings?section=projects&kind=code&id=${encodeURIComponent(project.id)}`,
          ),
        ),
      })) ?? [];
    }

    return collections
      ?.filter((collection) => !collection.isArchived)
      .map((collection) => ({
        id: `settings:collection:${collection.id}`,
        title: collection.name,
        keywords: `project collection settings ${collection.name}`,
        icon: ProjectFolder,
        projectIcon: collection.icon ?? undefined,
        iconTone: "blue",
        meta: "Project settings",
        onSelect: runAndClose(() =>
          navigate(
            `/settings?section=projects&kind=collection&id=${encodeURIComponent(collection.id)}`,
          ),
        ),
      })) ?? [];
  }, [collections, mode, navigate, projects, runAndClose]);

  const [projectBadges, setProjectBadges] = useState<ReadonlyMap<string, string | undefined>>();
  useEffect(() => {
    if (!open || !macWindowChrome || !window.api?.app?.commandMenu) return;
    const icons = new Set(projectSettingsItems.flatMap(({ projectIcon }) => projectIcon ? [projectIcon] : []));
    if (icons.size === 0) return;
    let active = true;
    void renderProjectBadges(icons).then((badges) => {
      if (active) setProjectBadges(badges);
    });
    return () => { active = false; };
  }, [darkMode, macWindowChrome, open, projectSettingsItems]);

  const suggestions = useMemo<MenuItemModel[]>(() => {
    const seenPrompts = new Set<string>();
    const promptItems: MenuItemModel[] = [];
    for (const artifact of [...runArtifacts].reverse()) {
      if (artifact.kind !== "prompt_suggestion") continue;
      const prompt = artifact.content?.trim();
      if (!prompt || seenPrompts.has(prompt)) continue;
      seenPrompts.add(prompt);
      promptItems.push({
        id: `prompt:${artifact.id}`,
        title: prompt,
        subtitle: "Prompt suggestion",
        keywords: "prompt suggestion continue öneri devam",
        icon: Sparkles,
        iconTone: "blue",
        onSelect: runAndClose(() => requestVisualizationFollowUp({ prompt })),
      });
      if (promptItems.length === 3) break;
    }

    return promptItems;
  }, [runAndClose, runArtifacts]);

  const openSearchResult = useCallback(async (result: GlobalSearchResult) => {
    close();
    if (result.kind === "mate") return navigate(assistantChatHref(result.id));
    if (result.kind === "playbook") return navigate(playbookHref(result.id));
    if (result.kind === "atlas") {
      if (!accountId) return;
      const isCurrent = captureScope();
      try {
        const { item } = await readAtlasSearchResult({ accountId, id: result.id });
        if (!isCurrent()) return;
        if (item.kind === "page") await openAtlasPage(item.id);
        else if (item.kind === "bookmark" && item.url) await openLink(item.url);
        else if (item.kind === "image" && item.path) setAtlasImage({ item, viewKey });
        else if (item.kind === "file" && item.path) documentViewer.open({
          path: item.path, fileName: item.fileName ?? item.title,
          docType: classifyDocType(item.path, true) ?? "md", byteSize: item.byteSize ?? undefined,
        });
        else toast.error("This Atlas item is no longer available");
      } catch (error) {
        if (isCurrent()) toast.error(error instanceof Error ? error.message : "Could not open this Atlas item");
      }
      return;
    }
    if (result.kind === "workspace" && result.workspaceId) {
      await openWorkspace(result.workspaceId);
      return;
    }
    if (result.kind === "document" && result.runId && result.path) {
      const docType = classifyDocType(result.path);
      if (docType) {
        setPendingDocument({ runId: result.runId, path: result.path, fileName: fileName(result.path), docType });
      }
    }
    await openRun(result);
  }, [accountId, captureScope, close, documentViewer, navigate, openAtlasPage, openLink, openRun, openWorkspace, viewKey]);

  const addAtlasToChat = useCallback(async (id: string) => {
    if (!chatDraft || !accountId || chatDraft.accountId !== accountId || getCurrentChatDraft() !== chatDraft) return;
    close();
    const transport = getTransport();
    const isCurrent = () => getCurrentChatDraft() === chatDraft && getTransport() === transport;
    try {
      const entry = await readAtlasSearchResult({ accountId, id });
      if (!isCurrent()) return;
      const addition = await atlasDraftAddition(entry, chatDraft.liveAtlasPages);
      if (!isCurrent()) return;
      if (addition.kind === "file" && !chatDraft.acceptsFiles) throw new Error("This chat cannot accept files");
      chatDraft.add(addition);
      toast.success("Added to current chat");
    } catch (error) {
      if (isCurrent()) toast.error(error instanceof Error ? error.message : "Could not add to the current chat");
    }
  }, [accountId, chatDraft, close]);

  const searchItem = useCallback(
    (result: GlobalSearchResult): MenuItemModel => {
      const atlas = result.kind === "atlas" ? { id: result.id, kind: result.atlasKind } : undefined;
      const icon = atlas ? ATLAS_ICONS[atlas.kind] : RECORD_ICONS[result.kind];
      const meta = atlas ? ATLAS_LABELS[atlas.kind]
        : result.kind === "run" && result.snippet ? result.subtitle ?? "Message" : RECORD_LABELS[result.kind];
      const id = `result:${result.kind}:${result.id}`;
      return {
        id,
        title: result.title,
        subtitle: result.snippet ? null : result.subtitle,
        detail: result.snippet,
        group: result.kind,
        icon,
        iconTone:
          result.kind === "document"
            ? "amber"
            : result.kind === "workspace"
              ? "blue"
              : undefined,
        meta,
        pin: searchRecordPin(id, result),
        path: "path" in result ? result.path : undefined,
        atlas,
        onSelect: () => openSearchResult(result),
      };
    },
    [openSearchResult],
  );

  const recordGroups = useMemo(() => {
    const mapped = shouldSearchRecords ? searchResults.map(searchItem) : [];
    return RECORD_GROUPS.map(([kind, heading]): [string, MenuItemModel[]] => [heading, mapped.filter(item => item.group === kind)]);
  }, [searchItem, searchResults, shouldSearchRecords]);

  const pinIndex = useMemo(() => new Set(pins.map(pin => pin.id)), [pins]);
  const activityItems = useMemo<MenuItemModel[]>(() => {
    return activity
      .flatMap<MenuItemModel>(({ run, status, label }) => {
        const provider = getProviderVariantById(run.providerId);
        if (!provider) return [];
        const workspace = workspaces?.find(({ id }) => id === run.workspaceId)
          ?? archivedWorkspaces?.find(({ id }) => id === run.workspaceId);
        const collection = collections?.find(({ id }) => id === run.collectionId);
        return [{
          ...searchItem({
            id: run.id,
            kind: "run",
            title: run.title?.trim() || run.goal?.split("\n").find(line => line.trim())?.trim() || "Untitled chat",
            subtitle: workspace?.name ?? collection?.name ?? null,
            snippet: null,
            updatedAt: Number(run.updatedAt),
            workspaceId: run.workspaceId,
            runId: run.id,
            collectionId: run.collectionId,
            spaceId: run.spaceId,
            providerId: provider.providerId,
            mode: run.mode,
            path: null,
          }),
          provider,
          meta: label,
          status,
          onSelect: () => {
            close();
            return jumpToRun(run);
          },
        }];
      });
  }, [activity, archivedWorkspaces, close, collections, jumpToRun, searchItem, workspaces]);

  const openPinned = useCallback(async (pin: Exclude<CommandMenuPin, { kind: "command" }>) => {
    if (!accountId) return;
    close();
    const isCurrent = captureScope();
    try {
      const result = await resolvePinnedRecord(dispatch, accountId, pin, isCurrent);
      if (!isCurrent()) return;
      if (result) await openSearchResult(result);
      else toast.error("This favorite is no longer available");
    } catch {
      if (isCurrent()) toast.error("Could not open this favorite");
    }
  }, [accountId, captureScope, close, dispatch, openSearchResult]);
  const pinnedItems = useMemo<MenuItemModel[]>(() => {
    const catalog = new Map([...quickActions, ...settingsItems, ...projectSettingsItems, ...commands]
      .map(item => [item.id, item]));
    return pins.map(pin => {
      const catalogItem = catalog.get(pin.id);
      if (catalogItem) return { ...catalogItem, pin };
      const atlas = pin.kind === "atlas" ? { id: pin.targetId, kind: pin.atlasKind } : undefined;
      const icon = atlas ? ATLAS_ICONS[atlas.kind] : pin.kind === "command" ? Settings : RECORD_ICONS[pin.kind];
      const meta = atlas ? ATLAS_LABELS[atlas.kind] : pin.kind === "command" ? "Command" : RECORD_LABELS[pin.kind];
      return {
        id: pin.id, title: pin.title, subtitle: pin.subtitle, icon, meta, pin, atlas,
        onSelect: pin.kind === "command"
          ? runAndClose(() => toast.error("This command is unavailable in the current view"))
          : () => openPinned(pin),
      };
    });
  }, [pins, quickActions, settingsItems, projectSettingsItems, commands, openPinned, runAndClose]);

  const filteredCommands = useMemo(
    () => fuzzyFilter(commands, query, 12),
    [commands, query],
  );
  const filteredQuickActions = useMemo(
    () => fuzzyFilter(quickActions, query, 8),
    [query, quickActions],
  );
  const filteredSettings = useMemo(
    () => fuzzyFilter(settingsItems, query, 12),
    [query, settingsItems],
  );
  const filteredProjectSettings = useMemo(
    () => fuzzyFilter(projectSettingsItems, query, 12),
    [projectSettingsItems, query],
  );
  const filteredSuggestions = useMemo(
    () => fuzzyFilter(suggestions, query, query ? 8 : 4),
    [query, suggestions],
  );
  const showingSearch = query.trim().length > 0;
  const groups = useMemo(() => {
    const leading: [string, MenuItemModel[]][] = showingSearch
      ? recordGroups
      : [["Activity", activityItems], [FAVORITES_HEADING, pinnedItems]];
    const groups: [string, MenuItemModel[]][] = [
      ...leading,
      ["Quick Actions", showingSearch ? filteredQuickActions : quickActions],
      ["Settings", showingSearch ? filteredSettings : settingsItems],
      ["Projects", showingSearch ? filteredProjectSettings : projectSettingsItems],
      ["Suggestions", showingSearch ? filteredSuggestions : suggestions],
      ["Commands", showingSearch ? filteredCommands : commands],
    ];
    return groups
      .map(([heading, items]): [string, MenuItemModel[]] => [heading, items
        .filter(item => showingSearch || heading === FAVORITES_HEADING || !pinIndex.has(item.id))])
      .filter(([, items]) => items.length);
  }, [showingSearch, recordGroups, activityItems, pinnedItems, pinIndex, filteredQuickActions, quickActions, filteredSettings, settingsItems,
    filteredProjectSettings, projectSettingsItems, filteredSuggestions, suggestions, filteredCommands, commands]);
  const searchError = shouldSearchRecords && isSearchError;
  const copyText = useCallback((text: string, message: string) => {
    close();
    void Promise.resolve().then(() => navigator.clipboard.writeText(text))
      .then(() => toast.success(message), () => toast.error("Could not copy to the clipboard"));
  }, [close]);
  const actionsFor = useCallback((item: MenuItemModel): ItemAction[] => {
    const actions: ItemAction[] = [
      { id: "open", title: "Open", icon: Enter, symbol: "return", dismiss: true, run: item.onSelect },
    ];
    const atlas = item.atlas;
    if (atlas && chatDraft && chatDraft.accountId === accountId &&
        (atlas.kind === "bookmark" || chatDraft.acceptsFiles || atlas.kind === "page" && chatDraft.liveAtlasPages)) {
      actions.push({ id: "add-to-current-chat", title: "Add to Current Chat", icon: Attach, symbol: "paperclip",
        dismiss: true, run: () => addAtlasToChat(atlas.id) });
    }
    const pin = item.pin ?? (item.group || item.id.startsWith("prompt:") ? undefined : {
      id: item.id, kind: "command" as const, title: item.title, subtitle: item.subtitle,
    });
    if (pinOwner && pin) {
      const pinned = pinIndex.has(pin.id);
      actions.push({
        id: pinned ? "unpin" : "pin",
        title: pinned ? "Remove from Favorites" : "Add to Favorites",
        symbol: pinned ? "star.fill" : "star",
        icon: pinned ? FilledStar : Star,
        run: () => dispatch(pinned
          ? unpinCommandMenuItem({ owner: pinOwner, id: pin.id })
          : pinCommandMenuItem({ owner: pinOwner, pin })),
      });
    }
    actions.push({
      id: "copy-title", title: "Copy title", icon: COMMAND_MENU_ICONS["copy-title"], symbol: "clipboard", dismiss: true,
      run: () => copyText(item.title, "Title copied"),
    });
    const path = item.path;
    if (path) actions.push({
      id: "copy-path", title: "Copy file path", icon: Clipboard, symbol: "doc.on.doc", dismiss: true,
      run: () => copyText(path, "File path copied"),
    });
    return actions;
  }, [accountId, addAtlasToChat, chatDraft, pinOwner, pinIndex, dispatch, copyText]);
  const nativeModel = useMemo(() => {
    const rows: NativeCommandMenuRow[] = [];
    const actions = new Map<string, MenuItemModel["onSelect"]>();
    const itemActions = new Map<string, Map<string, ItemAction["run"]>>();
    if (macWindowChrome && open) {
      for (const [heading, items] of groups) {
        rows.push({ heading });
        for (const item of items) {
          const { id, title, subtitle, detail, meta, status, shortcut, icon, iconTone, provider, projectIcon, onSelect } = item;
          const choices = actionsFor(item);
          rows.push({
            id, title, subtitle, detail, meta, status, shortcut, symbol: nativeSymbols.get(icon) ?? "gearshape", tone: iconTone,
            iconPng: icon === Chat ? nativeImages?.chatIcon : nativeImages?.icons.get(id),
            badgePng: projectIcon ? projectBadges?.get(projectIcon) : provider && nativeImages?.providerBadges.get(provider.providerId),
            iconLabel: provider?.label,
            actions: choices.map(({ id, title, symbol, dismiss }) => ({
              id, title, symbol, dismiss, iconPng: nativeImages?.icons.get(id),
            })),
          });
          actions.set(id, onSelect);
          itemActions.set(id, new Map(choices.map(action => [action.id, action.run])));
        }
      }
    }
    const snapshot: NativeCommandMenuSnapshot = { rows, revision, busy: isFetching, searchError };
    return { snapshot, actions, itemActions };
  }, [macWindowChrome, open, groups, revision, isFetching, searchError, actionsFor, nativeImages, projectBadges]);
  const showFallback = useNativeCommandMenu({
    enabled: macWindowChrome, open, ...nativeModel, onQuery: setQuery, close, getLogo: getCommandMenuLogo,
  });
  const items = showFallback ? groups.flatMap(([, group]) => group) : [];
  const currentResult = items.find(item => item.id === selectedResult) ?? items[0];
  const actionItem = currentResult?.id === actionTarget ? currentResult : undefined;
  const actionsOpen = !!actionItem;
  if (showFallback && actionTarget && !actionItem) setActionTarget(undefined);
  useLayoutEffect(() => {
    if (showFallback) (actionsOpen ? actionsRef.current : inputRef.current)?.focus();
  }, [showFallback, actionsOpen]);

  const pickResult = useCallback((id: string) => {
    setSelectedResult(id);
    inputRef.current?.focus();
  }, []);
  if (!showFallback) return image && (
    <Suspense fallback={null}>
      <AtlasImagePreview title={image.title} path={image.path} onClose={() => setAtlasImage(null)} />
    </Suspense>
  );

  const closeActions = () => setActionTarget(undefined);
  const toggleActions = () => {
    if (actionItem) closeActions();
    else if (currentResult) {
      setSelectedAction("open");
      setActionTarget(currentResult.id);
    }
  };
  const actionRows = actionItem ? actionsFor(actionItem).map<MenuItemModel>(action => ({
    id: action.id, title: action.title, icon: action.icon,
    onSelect: () => { closeActions(); return action.run(); },
  })) : [];

  return (
    <Modal
      isOpen={showFallback}
      onClose={close}
      aria-label="Search Mains and run commands"
      initialFocusRef={inputRef}
      placement="top"
      motion="command"
      backdrop="command"
      surface="bare"
      className="command-menu-motion mt-[min(2vh,20px)] w-[min(750px,calc(100vw-2rem))] overflow-visible"
    >
      <div
        className="relative"
        onKeyDownCapture={event => {
          if (event.nativeEvent.isComposing) return;
          const toggle = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
          if (toggle || (actionItem && event.key === "Escape")) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) toggleActions();
          }
        }}
        onPointerDownCapture={event => {
          if (actionItem && event.target instanceof Element && !event.target.closest("[data-search-action-controls]")) {
            closeActions();
          }
        }}
      >
        <Command
          label="Search Mains"
          value={currentResult?.id ?? ""}
          onValueChange={setSelectedResult}
          shouldFilter={false}
          disablePointerSelection
          loop
          className="flex min-h-0 flex-col gap-3 bg-transparent"
        >
          <div className={`${COMMAND_SURFACE} flex h-14 shrink-0 items-center gap-3 rounded-3xl px-4`}>
            <MainsStroke className="size-5 shrink-0 text-primary-500 dark:text-primary-400" />
            <Command.Input
              ref={inputRef}
              value={query}
              onValueChange={text => setQuery({ text, revision: 0 })}
              placeholder="Search chats, workspaces, documents, and commands…"
              aria-label="Search"
              className="h-full min-w-0 flex-1 bg-transparent text-sm text-primary-950 placeholder:text-primary-400 dark:text-primary-50 dark:placeholder:text-primary-500"
            />
            {isFetching && (
              <span
                className="size-3.5 animate-spin rounded-full border-2 border-primary-300 border-t-primary-700 dark:border-primary-700 dark:border-t-primary-200"
                aria-label="Searching"
              />
            )}
          </div>

          <div className={`${COMMAND_SURFACE} min-h-0 overflow-hidden rounded-4xl pb-13`}>
            <Command.List
              aria-busy={isFetching}
              className="noscrollbar max-h-[min(22.5rem,55vh)] min-h-24 overflow-y-auto overscroll-contain pt-1 pb-1.5"
            >
              {groups.length === 0 && !isFetching && (
                <div className="flex min-h-32 flex-col items-center justify-center px-8 text-center">
                  <Search className="mb-3 size-5 text-primary-400" />
                  <p className="text-s font-medium text-primary-700 dark:text-primary-200">Nothing found</p>
                  <p className="mt-1 text-xs text-primary-400 dark:text-primary-500">
                    Try a chat title, workspace, document, or command.
                  </p>
                </div>
              )}

              {searchError && (
                <div className="mx-3 mb-1 rounded-xl border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
                  Content search is temporarily unavailable. Commands still work.
                </div>
              )}

              {groups.map(([heading, items]) => <MenuGroup key={heading} heading={heading} items={items} onPick={pickResult} />)}
            </Command.List>
          </div>
        </Command>

        <div data-search-action-controls className="glass-toggle absolute right-3 bottom-2 flex items-center rounded-full p-1">
          <Button
            variant="bare"
            className={DOCK_BUTTON}
            disabled={!currentResult}
            onClick={() => void currentResult?.onSelect()}
          >
            Open Command <DockKeycap>↵</DockKeycap>
          </Button>
          <Button
            variant="bare"
            className={DOCK_BUTTON}
            disabled={!currentResult}
            aria-expanded={!!actionItem}
            aria-controls={actionItem ? "search-mains-result-actions" : undefined}
            onClick={toggleActions}
          >
            Actions
            <span className="flex items-center gap-0.5">
              <DockKeycap>{ACTION_MODIFIER}</DockKeycap>
              <DockKeycap>K</DockKeycap>
            </span>
          </Button>
        </div>

        {actionItem && (
          <Command
            ref={actionsRef}
            id="search-mains-result-actions"
            label={`Actions for ${actionItem.title}`}
            tabIndex={-1}
            data-search-action-controls
            value={selectedAction}
            onValueChange={setSelectedAction}
            shouldFilter={false}
            disablePointerSelection
            loop
            className="glass-card animate-dropdown-in absolute right-3 bottom-14 z-10 w-max min-w-[min(260px,calc(100%-1.5rem))] max-w-[min(300px,calc(100%-1.5rem))] overflow-hidden rounded-2xl shadow-xl outline-none"
            style={{ transformOrigin: "bottom right" }}
          >
            <div className="w-0 min-w-full truncate px-4 pt-3 pb-1 text-xs font-medium text-primary-500 dark:text-primary-400">
              {actionItem.title}
            </div>
            <Command.List className="noscrollbar max-h-[35vh] overflow-y-auto overscroll-contain py-1.5">
              {actionRows.map(item => <MenuRow key={item.id} item={item} />)}
            </Command.List>
          </Command>
        )}
      </div>
    </Modal>
  );
}
