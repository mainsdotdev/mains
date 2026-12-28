import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, Fragment } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Heading2,
  Heading3,
  Body,
  Muted,
  Text,
  Button,
  CopyButton,
  AsciiSpinner,
  Input,
  Select,
  SegmentedTabs,
  HorizontalFadeScroller,
  StatusBadge,
  type StatusTone,
} from "@/components/ui";
import {
  useReadProviderPluginQuery,
} from "@/lib/redux/api";
import type {
  ConnectorMcpServerInfo,
  MarketplaceInfo,
  PluginAppSummary,
  PluginInfo,
  PluginScope,
} from "@/lib/redux/api";
import { PROVIDER_IDS } from "../../../../shared/provider-ids";
import { getPluginInstallBlockReason } from "../../../../shared/plugin-install-availability";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { faviconUrlForHref } from "@/lib/favicon-url";
import { proxiedImageSrc } from "@/lib/proxied-image-src";
import { appEvents } from "@/lib/transport/events";
import { getTransport, onTransportChange } from "@/lib/transport/registry";
import { TerminalSection } from "@/features/workspace/components/terminal-section";
import { usePluginMutations } from "../hooks/use-plugin-mutations";
import { usePluginCatalog } from "../hooks/use-plugin-catalog";
import { useConnectorOAuth } from "../hooks/use-connector-oauth";
import {
  Search,
  Check,
  Apps,
  Plus,
  ArrowUp,
  Close,
  Download,
  External,
  Figma,
  Gmail,
  Github,
  GoogleCalendar,
  Linear,
  Lock,
  Minus,
  Notion,
  Refresh,
  Sparkles,
  Slack,
  Warning,
} from "@/components/ui/icons";

// ── Helpers ──

/** Format technical include names to human-readable titles.
 *  "github:gh-address-comments" → "Address Comments"
 *  "connector_76869538..." → "GitHub" (fallback to plugin name)
 *  "linear:linear" → "Linear"
 */
function formatIncludeName(raw: string): string {
  // Strip prefix like "github:", "linear:" etc.
  const afterColon = raw.includes(":") ? raw.split(":").pop()! : raw;
  // Strip common prefixes like "gh-", "asdk_app_", "connector_"
  let cleaned = afterColon
    .replace(/^(gh-|asdk_app_|connector_)[a-f0-9]{20,}$/i, "") // hash-only IDs → empty
    .replace(/^gh-/, "")
    .replace(/^asdk_app_.*$/, "")
    .replace(/^connector_.*$/, "");
  if (!cleaned) {
    // Fallback: use the part before ":"
    cleaned = raw.includes(":") ? raw.split(":")[0] : raw;
  }
  // Convert kebab-case to Title Case
  return cleaned
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Common acronyms to upper-case when humanizing slug-style plugin names. */
const PLUGIN_NAME_ACRONYMS = new Set([
  "ai", "api", "aws", "cli", "css", "db", "etl", "gcp", "html", "http", "id",
  "io", "js", "json", "jwt", "k8s", "llm", "mcp", "ml", "pdf", "sdk", "sql",
  "ssh", "ui", "ux", "url", "s3", "gpu", "cpu", "sso", "crm", "orm",
]);

/** "agent-sdk-dev" → "Agent SDK Dev". Used when a plugin has no displayName
 *  (Claude marketplace plugins are slug-named). Codex plugins keep their own
 *  displayName, so this only ever runs on the raw-name fallback. */
function humanizePluginName(raw: string): string {
  const words = raw
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => {
      const lower = w.toLowerCase();
      if (PLUGIN_NAME_ACRONYMS.has(lower)) return lower.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    });
  return words.length ? words.join(" ") : raw;
}

/** "database" → "Database", "machine-learning" → "Machine Learning". */
function formatCategory(cat: string): string {
  return cat
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Compact install-count label: 940 → "940", 2293 → "2.3k", 948012 → "948k". */
function formatInstalls(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

function marketplaceLabel(marketplace: string): string {
  if (marketplace === "claude-plugins-official") return "Official Claude Code";
  if (marketplace === "anthropic-plugin-directory") return "Anthropic Directory";
  return marketplace;
}

const CLAUDE_PLUGIN_BRANDS = new Map<string, { name: string; Icon?: typeof Github; logo?: string }>([
  ["github", { name: "GitHub", Icon: Github }],
  ["slack", { name: "Slack", Icon: Slack }],
  ["notion", { name: "Notion", Icon: Notion }],
  ["figma", { name: "Figma", Icon: Figma }],
  ["linear", { name: "Linear", Icon: Linear }],
  ["gmail", { name: "Gmail", Icon: Gmail }],
  ["google-calendar", { name: "Google Calendar", Icon: GoogleCalendar }],
  ["browser-use", { name: "Browser Use", logo: "https://browser-use.com/favicon-32x32.png" }],
  ["synthflow", { name: "Synthflow", logo: "https://raw.githubusercontent.com/synthflowai/anthropicplugin/e2b375d91cac13dc740e8c965c2f84ced3320516/plugins/synthflow/.claude-plugin/icon.png" }],
  ["zyte-web-data", { name: "Zyte Web Data", logo: "https://www.zyte.com/favicon-32x32.png?v=2" }],
  ["aiven", { name: "Aiven", logo: "https://aiven.io/favicons/favicon-64x64.png" }],
  ["alloydb", { name: "AlloyDB", logo: "https://docs.cloud.google.com/_static/clouddocs/images/icons/products/alloydb-color.svg" }],
]);

function isAnthropicMarketplace(marketplace: string | undefined): boolean {
  return marketplace === "claude-plugins-official" || marketplace === "anthropic-plugin-directory";
}

function claudePluginBrand(plugin: PluginInfo, marketplace: string | undefined) {
  if (!isAnthropicMarketplace(marketplace)) return;
  return CLAUDE_PLUGIN_BRANDS.get(plugin.name.toLowerCase());
}

const SHARED_PLUGIN_HOMEPAGE_HOSTS = new Set([
  "github.com", "raw.githubusercontent.com", "gitlab.com", "bitbucket.org", "npmjs.com", "pypi.org",
]);

function claudePluginFavicon(websiteUrl: string | undefined, marketplace: string | undefined) {
  if (!isAnthropicMarketplace(marketplace)) return;
  const favicon = faviconUrlForHref(websiteUrl);
  if (!favicon?.startsWith("https://")) return;
  const { hostname, port } = new URL(favicon);
  // A repository homepage identifies the host's logo, which would be shared by unrelated plugins.
  if (port || SHARED_PLUGIN_HOMEPAGE_HOSTS.has(hostname.replace(/^www\./, ""))) return;
  return favicon;
}

function pluginDisplayName(plugin: PluginInfo, marketplace?: string): string {
  return plugin.interface?.displayName || claudePluginBrand(plugin, marketplace)?.name || humanizePluginName(plugin.name);
}

/** Deterministic background for a plugin's initial when artwork is unavailable. */
function pluginAvatarColor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 50% 45%)`;
}

function PluginLogo({
  plugin,
  marketplace,
  size = "md",
}: {
  plugin: PluginInfo;
  marketplace?: string;
  size?: "sm" | "md" | "lg";
}) {
  const [failedLogos, setFailedLogos] = useState<string[]>([]);
  const sizeClass =
    size === "lg" ? "size-14" : size === "md" ? "size-8" : "size-8";
  const roundedClass = size === "lg" ? "rounded-2xl" : "rounded-xl";
  const textSize =
    size === "lg" ? "text-xl" : size === "md" ? "text-sm" : "text-xs";
  const brandColor = plugin.interface?.brandColor;
  const catalogLogo = plugin.interface?.logo;
  const brand = claudePluginBrand(plugin, marketplace);
  const logo = [
    catalogLogo,
    brand?.logo,
    brand?.Icon ? undefined : claudePluginFavicon(plugin.interface?.websiteUrl, marketplace),
  ].find((url) => url && !failedLogos.includes(url));
  const name = pluginDisplayName(plugin, marketplace);
  // No brand color (Claude plugins) → derive a stable color from the id so each
  // plugin gets a distinct avatar instead of an identical grey one.
  const generatedColor = brandColor ? null : pluginAvatarColor(plugin.id || plugin.name);

  if (logo) {
    return (
      <img
        key={logo}
        src={proxiedImageSrc(logo)}
        alt={name}
        loading="lazy"
        decoding="async"
        className={`${sizeClass} ${roundedClass} shrink-0 ${logo === catalogLogo ? "object-cover" : "object-contain"}`}
        onError={() => setFailedLogos((failed) => [...failed, logo])}
      />
    );
  }

  if (brand?.Icon) {
    const { Icon } = brand;
    return (
      <span className={`${sizeClass} ${roundedClass} grid shrink-0 place-items-center bg-primary-200/60 text-primary-900 dark:bg-primary/10 dark:text-primary-100`}>
        <Icon aria-hidden="true" className={size === "lg" ? "size-8" : "size-6"} />
      </span>
    );
  }

  return (
    <div
      className={`${sizeClass} ${roundedClass} flex items-center justify-center font-semibold ${textSize} text-primary shrink-0`}
      style={{ backgroundColor: brandColor || generatedColor || "var(--color-primary-500)" }}
    >
      {name.charAt(0).toUpperCase()}
    </div>
  );
}

function InstalledPluginShelf({
  plugins,
  isLoading,
  onSelect,
  claudeMarketplaces,
}: {
  plugins: PluginInfo[];
  isLoading: boolean;
  onSelect: (pluginId: string) => void;
  claudeMarketplaces?: ReadonlyMap<string, MarketplaceInfo>;
}) {
  if (!isLoading && plugins.length === 0) return null;

  return (
    <section className="mb-8" aria-label="Installed plugins">
      <Body weight="medium" className="mb-3">
        Installed
      </Body>
      <HorizontalFadeScroller arrows contentClassName="flex gap-3 w-max px-0.5 pr-10">
        {isLoading
          ? Array.from({ length: 7 }, (_, index) => (
              <div
                key={index}
                className="size-12 shrink-0 rounded-2xl button-neutral border-0 animate-pulse"
                aria-hidden="true"
              />
            ))
          : plugins.map((plugin) => {
              const marketplace = claudeMarketplaces?.get(plugin.id)?.name;
              const label = marketplace ? marketplaceLabel(marketplace) : undefined;
              const name = pluginDisplayName(plugin, marketplace);
              return (
                <Button
                  key={plugin.id}
                  tooltip={label ? `${name} · ${label}` : name}
                  tooltipPosition="bottom"
                  aria-label={`Open ${name}`}
                  aria-description={label}
                  onClick={() => onSelect(plugin.id)}
                  className={`size-12 shrink-0 snap-start rounded-2xl button-neutral border-0 flex items-center justify-center focus-visible:ring-accent/70 ${
                    plugin.enabled ? "" : "opacity-55"
                  }`}
                >
                  <PluginLogo plugin={plugin} marketplace={marketplace} size="md" />
                </Button>
              );
            })}
      </HorizontalFadeScroller>
    </section>
  );
}

/** Group plugin apps by marketplace category, preserving first-seen order. */
function groupAppsByCategory(
  apps: PluginAppSummary[],
): Array<{ category: string | null; apps: PluginAppSummary[] }> {
  const groups: Array<{ category: string | null; apps: PluginAppSummary[] }> = [];
  const indexByCategory = new Map<string, number>();
  for (const app of apps) {
    const category = app.category ?? null;
    const key = category ?? "";
    let i = indexByCategory.get(key);
    if (i === undefined) {
      i = groups.length;
      indexByCategory.set(key, i);
      groups.push({ category, apps: [] });
    }
    groups[i].apps.push(app);
  }
  return groups;
}

/**
 * Prefer the app-directory icon. Some first-party connectors intentionally
 * publish no app icon, so a one-app plugin can reuse its own branded logo.
 */
function AppIncludeIcon({
  app,
  fallbackIcon,
}: {
  app: PluginAppSummary;
  fallbackIcon?: string;
}) {
  const sources = [app.iconUrl, fallbackIcon].filter(
    (source, index, all): source is string =>
      Boolean(source) && all.indexOf(source) === index,
  );
  const [sourceIndex, setSourceIndex] = useState(0);
  const source = sources[sourceIndex];
  if (source) {
    return (
      <img
        src={proxiedImageSrc(source)}
        alt=""
        loading="lazy"
        decoding="async"
        className="size-7 rounded-lg object-cover shrink-0"
        onError={() => setSourceIndex((index) => index + 1)}
      />
    );
  }
  return (
    <div className="size-7 rounded-lg bg-primary-200 dark:bg-primary/10 flex items-center justify-center shrink-0">
      <Apps className="size-4 text-primary-800 dark:text-primary-200" />
    </div>
  );
}

function McpIncludeIcon({ iconUrl }: { iconUrl?: string }) {
  const [failedIcon, setFailedIcon] = useState<string>();
  if (iconUrl && iconUrl !== failedIcon) {
    return <img src={proxiedImageSrc(iconUrl)} alt="" loading="lazy" decoding="async"
      className="size-8 shrink-0 rounded-lg object-contain"
      onError={() => setFailedIcon(iconUrl)} />;
  }
  return (
    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-200/60 dark:bg-primary/10">
      <Text as="span" size="xs" tone="subtle">MCP</Text>
    </div>
  );
}

type ConnectionStatus = {
  label: string;
  tone: StatusTone;
  icon?: typeof Check;
};

function appConnectionState(app: PluginAppSummary): ConnectionStatus {
  if (app.callable) return { label: "Connected", tone: "success", icon: Check };
  if (app.runtimeEnabled === false || app.isEnabled === false) {
    return { label: "Disabled", tone: "neutral", icon: Minus };
  }
  if (app.installed) return { label: "Needs setup", tone: "warning", icon: Warning };
  if (app.installed === false && app.needsAuth) {
    return { label: "Not connected", tone: "warning", icon: Warning };
  }
  if (app.isAccessible) return { label: "Available", tone: "neutral" };
  return { label: "Included", tone: "neutral" };
}

function mcpConnectionState(server: ConnectorMcpServerInfo): ConnectionStatus & {
  action: "Connect" | "Reconnect" | null;
} {
  if (server.runtimeStatus === "connected") {
    return { label: "Connected", tone: "success", icon: Check, action: null };
  }
  if (server.runtimeStatus === "starting") {
    return { label: "Connecting", tone: "info", icon: Refresh, action: null };
  }
  if (
    server.runtimeStatus === "authenticationRequired" ||
    server.authStatus === "notLoggedIn"
  ) {
    return {
      label: "Authentication required",
      tone: "warning",
      icon: Lock,
      action: "Connect",
    };
  }
  if (server.runtimeStatus === "failed" && server.authStatus === "oAuth") {
    return {
      label: "Reconnect required",
      tone: "warning",
      icon: Refresh,
      action: "Reconnect",
    };
  }
  if (server.runtimeStatus === "failed") {
    return { label: "Connection failed", tone: "danger", icon: Close, action: null };
  }
  if (server.runtimeStatus === "disabled") {
    return { label: "Disabled", tone: "neutral", icon: Minus, action: null };
  }
  return { label: "Included", tone: "neutral", action: null };
}

// ── Plugin Card (Connection-style) ──

function PluginCard({
  plugin,
  marketplace,
  onSelect,
  onInstall,
  onUninstall,
  isInstalling,
  compact = false,
}: {
  plugin: PluginInfo;
  marketplace?: string;
  onSelect: () => void;
  onInstall: () => void;
  onUninstall: () => void;
  isInstalling: boolean;
  /** Tighter padding and smaller controls for the featured grid. */
  compact?: boolean;
}) {
  const name = pluginDisplayName(plugin, marketplace);
  const description = plugin.interface?.shortDescription || "";
  const marketplaceName = marketplace ? marketplaceLabel(marketplace) : undefined;
  const installs = plugin.installs && plugin.installs > 0 ? `${formatInstalls(plugin.installs)} installs` : undefined;
  const compactMarketplace = compact ? marketplaceName : undefined;
  const installBlockReason = plugin.installed
    ? null
    : getPluginInstallBlockReason(plugin);

  return (
    <div
      className={`glass-surface cursor-pointer rounded-3xl transition-colors flex items-center gap-3 ${
        compact ? "p-4" : "px-4 py-6"
      }`}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      title={compactMarketplace ? installs : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter") onSelect();
      }}
    >
      <PluginLogo plugin={plugin} marketplace={marketplace} size="md" />
      <div className="flex-1 min-w-0">
        <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <Text as="span" weight="medium" className="truncate">
            {name}
          </Text>
          {plugin.installed && !plugin.enabled && (
            <StatusBadge tone="neutral" icon={Minus}>Disabled</StatusBadge>
          )}
          {plugin.updateAvailable && (
            <StatusBadge tone="info" icon={Download}>Update</StatusBadge>
          )}
          {installBlockReason && (
            <StatusBadge tone="warning" icon={Warning}>Unavailable</StatusBadge>
          )}
          {compactMarketplace && (
            <Text as="span" size="xxs" tone="subtle" className="min-w-0 grow basis-0 truncate" title={compactMarketplace}>
              {compactMarketplace}
            </Text>
          )}
        </div>
        <Text
          as="div"
          size="xs"
          tone="subtle"
          className={`flex items-center gap-2 min-w-0 ${compact ? "min-h-lh" : ""}`}
        >
          <span className="truncate">{description}</span>
          {installs && !compactMarketplace && (
            <span className="shrink-0 tabular-nums opacity-70">
              {installs}
            </span>
          )}
        </Text>
        {!compact && marketplaceName && (
          <Text as="div" size="xs" tone="subtle" className="mt-1 truncate" title={marketplace}>
            {marketplaceName}
          </Text>
        )}
      </div>
      <Button
        type="button"
        className={`shrink-0 ${compact ? "size-7" : "size-8"} flex items-center justify-center rounded-full text-lg transition-colors cursor-pointer ${
          plugin.installed
            ? plugin.enabled
              ? "bg-success/15 text-success"
              : "bg-primary-200/60 dark:bg-primary-800/20 text-primary-600 dark:text-primary-400 hover:bg-primary-300/60 dark:hover:bg-primary-700/30"
            : "button-neutral border-0 text-primary-800 not-dark:bg-primary-200/65 not-dark:enabled:hover:bg-primary-200/85 dark:text-primary-200"
        }`}
        onClick={(e) => {
          e.stopPropagation();
          if (plugin.installed) {
            onUninstall();
          } else {
            onInstall();
          }
        }}
        disabled={isInstalling || Boolean(installBlockReason)}
        title={installBlockReason ?? undefined}
      >
        {isInstalling ? (
          <div className="mb-1 px-1.5">
            <AsciiSpinner variant="null" />
          </div>
        ) : plugin.installed ? (
          <Check className="size-4" />
        ) : (
          <Plus className="size-4" />
        )}
      </Button>
    </div>
  );
}

// ── Plugin Detail ──

const detailRowsClassName =
  "rounded-3xl bg-(--glass-fill-surface) px-4 py-1.5 sm:px-6 divide-y divide-primary-200/60 dark:divide-primary-800/20";

function ConnectedAccounts({ apps }: { apps: PluginAppSummary[] }) {
  const connected = apps.filter(app => app.callable && app.connectedAccounts?.length);
  if (!connected.length) return null;
  return (
    <section className="mb-8" aria-label="Connected accounts">
      <Heading3 className="mb-3">Connected accounts</Heading3>
      <div className="space-y-3">
        {connected.map(({ id, name, connectedAccounts, installUrl }) => (
          <div key={id} className={detailRowsClassName}>
            {apps.length > 1 && (
              <Text as="div" size="s" weight="medium" className="py-3">{name}</Text>
            )}
            {connectedAccounts?.map(({ displayName, label }, index) => (
              <div key={index} className="flex items-center gap-3 py-3">
                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full text-sm font-medium text-primary"
                  style={{ backgroundColor: pluginAvatarColor(displayName) }}>
                  {Array.from(displayName)[0]?.toUpperCase()}
                </span>
                <div className="min-w-0">
                  <Text as="div" size="sm" className="truncate" title={displayName}>{displayName}</Text>
                  {label && <Text as="div" size="s" tone="muted" className="truncate" title={label}>{label}</Text>}
                </div>
              </div>
            ))}
            {installUrl?.startsWith("https://chatgpt.com/") && (
              <Button
                variant="bare"
                aria-label={apps.length > 1 ? `Manage ${name} in ChatGPT` : undefined}
                onClick={() => window.api.shell.openExternal(installUrl)}
                className="flex w-full items-center gap-3 py-3 text-sm text-primary-900 dark:text-primary-100 hover:text-accent"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-200/60 dark:bg-primary/10">
                  <External aria-hidden="true" className="size-4" />
                </span>
                Manage in ChatGPT
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function PluginDetail({
  plugin,
  providerId,
  marketplace,
  marketplacePath,
  onBack,
  onInstall,
  onUninstall,
  onToggleEnabled,
  onUpdate,
  installScope,
  onScopeChange,
  isBusy,
  isInstalling,
  isToggling,
  isUpdating,
}: {
  plugin: PluginInfo;
  providerId: string;
  marketplace?: string;
  marketplacePath: string;
  onBack: () => void;
  onInstall: () => void;
  onUninstall: () => void;
  onToggleEnabled: () => void;
  onUpdate: () => void;
  installScope: PluginScope;
  onScopeChange: (scope: PluginScope) => void;
  isBusy: boolean;
  isInstalling: boolean;
  isToggling: boolean;
  isUpdating: boolean;
}) {
  const iface = plugin.interface;
  const name = pluginDisplayName(plugin, marketplace);
  const pluginName = plugin.name || plugin.id.split("@")[0];
  const isClaude = providerId === PROVIDER_IDS.claude;
  // Codex remote-catalog plugins have no plugin-level enable/disable — their
  // enabled state lives server-side and the config flag is ignored. Only
  // install/uninstall applies.
  const supportsEnableToggle = plugin.source?.type !== "remote";

  // Remote-catalog plugins have no marketplace path — the codex driver resolves
  // them by backend id, so an empty path is fine to send.
  const { data: detail, isFetching, refetch: refetchDetail } = useReadProviderPluginQuery(
    { providerId, pluginName, marketplacePath, ...(isClaude ? { pluginId: plugin.id } : {}) },
    { skip: !pluginName, refetchOnMountOrArgChange: true },
  );
  const { startLogin, isPending: isOAuthPending } = useConnectorOAuth(providerId);
  const transport = useSyncExternalStore(onTransportChange, getTransport);
  const [terminal, setTerminal] = useState<{
    id: string;
    transport: typeof transport;
    title: string;
    cwd: string;
    pendingCommand: string | null;
  } | null>(null);
  const activeTerminal = terminal?.transport === transport && plugin.installed && plugin.enabled ? terminal : null;
  const controlsBusy = isBusy || !!activeTerminal;
  const terminalId = activeTerminal?.id;
  const terminalRef = useRef<HTMLDivElement>(null);
  if (terminal && !activeTerminal) setTerminal(null);

  useLayoutEffect(() => onTransportChange(() => setTerminal(null)), []);
  useEffect(() => {
    const panel = terminalRef.current;
    if (!terminalId || !panel) return;

    let active = true;
    const animations = panel.getAnimations?.() ?? [];
    void Promise.allSettled(animations.map(({ finished }) => finished)).then(() => {
      if (!active) return;
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      panel.scrollIntoView?.({ block: "nearest", behavior: reducedMotion ? "instant" : "smooth" });
    });
    return () => { active = false; };
  }, [terminalId]);

  function connectServer(server: ConnectorMcpServerInfo) {
    if (!isClaude) {
      void startLogin(server.name);
      return;
    }
    if (isFetching || !server.terminalLogin || getTransport() !== transport) return;
    const { command, cwd } = server.terminalLogin;
    setTerminal((current) => current ?? {
      id: `claude-mcp-${crypto.randomUUID()}`,
      transport,
      title: `Connect ${server.title || server.name}`,
      cwd,
      pendingCommand: command,
    });
  }

  const onTerminalExit = useCallback((exitCode: number) => {
    if (!terminalId || getTransport() !== transport) return;
    if (exitCode === 0) setTerminal((current) => current?.id === terminalId ? null : current);
    void refetchDetail();
  }, [terminalId, transport, refetchDetail]);

  const closeTerminal = useCallback(() => {
    setTerminal((current) => current?.id === terminalId ? null : current);
    if (getTransport() === transport) void refetchDetail();
  }, [terminalId, transport, refetchDetail]);

  useEffect(() => {
    if (!pluginName || terminalId) return;
    const refresh = () => { void refetchDetail(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const off = appEvents.providers.onConnectorsUpdated(({ providerId: changedId }) => {
      if (changedId === providerId) refresh();
    });
    // ChatGPT-hosted setup has no callback into Mains. Re-read its runtime
    // state when the user returns from the browser or reopens this detail.
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      off();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [providerId, pluginName, terminalId, refetchDetail]);

  const hasIncludes =
    detail &&
    (detail.skills.length > 0 ||
      detail.apps.length > 0 ||
      detail.mcpServers.length > 0 ||
      Boolean(detail.mcpServerStatuses?.length));
  const mcpServerStatuses: ConnectorMcpServerInfo[] =
    detail?.mcpServerStatuses ??
    detail?.mcpServers.map((name) => ({
      name,
      runtimeStatus: isClaude && plugin.installed && !plugin.enabled ? "disabled" as const : null,
      authStatus: "unknown" as const,
      toolCount: 0,
    })) ??
    [];

  // The detail read carries marketplace.json fallback fields (developer,
  // category, website) that the list payload lacks — prefer it for the
  // Information table. The header keeps using the list `iface` (its
  // displayName is the humanized one).
  const info = detail?.summary.interface ?? iface;
  const normalizeRepoUrl = (u?: string | null) =>
    (u ?? "").replace(/\.git$/, "").replace(/\/+$/, "");
  // Source repo link — only when it's a real URL that isn't just the website.
  const rawSourcePath = plugin.source?.path ?? "";
  const sourceUrl =
    /^https?:\/\//.test(rawSourcePath) &&
    normalizeRepoUrl(rawSourcePath) !== normalizeRepoUrl(info?.websiteUrl)
      ? rawSourcePath
      : undefined;
  const installCount = plugin.installs ?? detail?.uniqueInstalls ?? null;
  const lastUpdated = detail?.lastUpdated ?? null;
  const installedAt = plugin.installedAt ?? detail?.summary.installedAt ?? null;
  const installBlockReason = plugin.installed
    ? null
    : getPluginInstallBlockReason(plugin) ??
      (detail?.summary
        ? getPluginInstallBlockReason(detail.summary)
        : null);
  const hasInformation = !!(
    info?.category ||
    info?.developerName ||
    info?.websiteUrl ||
    info?.privacyPolicyUrl ||
    info?.termsOfServiceUrl ||
    sourceUrl ||
    installCount != null ||
    installedAt != null ||
    lastUpdated
  );

  return (
    <div className="mb-12">
      <Button
        onClick={onBack}
        className="flex items-center gap-1.5 text-sm text-primary-600 dark:text-primary-400 hover:text-primary-900 dark:hover:text-primary-100 mb-6 cursor-pointer"
      >
        <ArrowUp className="size-4 rotate-270 -ml-1" />
        Back to plugins
      </Button>

      <div className="flex items-start gap-4 mb-6">
        <PluginLogo plugin={plugin} marketplace={marketplace} size="lg" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <Heading2>{name}</Heading2>
              {marketplace && (
                <Text as="div" size="xs" tone="subtle" className="mt-1 truncate" title={marketplace}>
                  {marketplaceLabel(marketplace)}
                </Text>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!plugin.installed ? (
                <>
                  {isClaude && (
                    <Select<PluginScope>
                      value={installScope}
                      aria-label="Plugin install scope"
                      onChange={onScopeChange}
                      title="Select Scope"
                      options={[
                        { value: "user", label: "User", description: "Global (all projects)" },
                        { value: "project", label: "Project", description: "This project (shared)" },
                        { value: "local", label: "Local", description: "This project (private)" },
                      ]}
                    />
                  )}
                  <Button
                    onClick={onInstall}
                    disabled={isBusy || Boolean(installBlockReason)}
                    isLoading={isInstalling}
                    title={installBlockReason ?? undefined}
                    variant="primary"
                  >
                    Add
                  </Button>
                </>
              ) : (
                <>
                  {plugin.updateAvailable && (
                    <Button onClick={onUpdate} disabled={controlsBusy} isLoading={isUpdating} variant="primary">Update</Button>
                  )}
                  {supportsEnableToggle && (
                    <Button onClick={onToggleEnabled} disabled={controlsBusy} isLoading={isToggling} variant="secondary">
                      {plugin.enabled ? "Disable" : "Enable"}
                    </Button>
                  )}
                  <Button onClick={onUninstall} disabled={controlsBusy} isLoading={isInstalling} variant="secondary">Uninstall</Button>
                </>
              )}
            </div>
          </div>
          {installBlockReason && (
            <Text as="div" size="xs" tone="warning" className="mt-2">
              {installBlockReason}
            </Text>
          )}
        </div>
      </div>

      {/* Screenshots */}
      {/* {iface?.screenshots && iface.screenshots.length > 0 && (
        <div className="mb-6 overflow-x-auto flex gap-3 pb-2">
          {iface.screenshots.map((src, i) => (
            <img
              key={i}
              src={proxiedImageSrc(src)}
              alt={`${name} screenshot ${i + 1}`}
              loading="lazy"
              decoding="async"
              className="h-48 rounded-xl object-cover"
            />
          ))}
        </div>
      )} */}

      {/* Long description */}
      {(detail?.description || iface?.longDescription) && (
        <div className="mb-8">
          <Body className="whitespace-pre-wrap">
            {detail?.description || iface?.longDescription}
          </Body>
        </div>
      )}

      {providerId === PROVIDER_IDS.codex && plugin.installed && detail && (
        <ConnectedAccounts apps={detail.apps} />
      )}

      {/* Includes */}
      {hasIncludes && (
        <div className="mb-8">
          <Heading3 className="mb-3">Includes</Heading3>
          <div className={detailRowsClassName}>
            {groupAppsByCategory(detail.apps).map(({ category, apps: categoryApps }) => (
              <Fragment key={category ?? "uncategorized"}>
                {category && (
                  <Text
                    as="div"
                    size="xs"
                    tone="subtle"
                    weight="medium"
                    className="pt-2.5 pb-1"
                  >
                    {category}
                  </Text>
                )}
                {categoryApps.map((app) => {
                  const state = appConnectionState(app);
                  const fallbackIcon =
                    detail.apps.length === 1
                      ? info?.logo ?? iface?.logo
                      : undefined;
                  return (
                    <div
                      key={app.id}
                      className="flex flex-wrap items-center gap-3 py-3"
                    >
                      <AppIncludeIcon app={app} fallbackIcon={fallbackIcon} />
                      <div className="min-w-20 flex-1">
                        <IncludeText
                          name={app.name || name}
                          kind="App"
                          description={app.description}
                        />
                      </div>
                      {plugin.installed && state.label !== "Included" && (
                        <StatusBadge tone={state.tone} icon={state.icon}>{state.label}</StatusBadge>
                      )}
                      {plugin.installed &&
                        !app.callable &&
                        app.isEnabled !== false &&
                        app.installUrl && (
                          <Button
                            variant="secondary"
                            className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-0"
                            onClick={() =>
                              window.api.shell.openExternal(app.installUrl!)
                            }
                          >
                            <span>Connect</span>
                          </Button>
                        )}
                    </div>
                  );
                })}
              </Fragment>
            ))}
            {mcpServerStatuses.map((server) => {
              const state = mcpConnectionState(server);
              return (
                <div
                  key={server.name}
                  className="flex flex-wrap items-center gap-3 py-3"
                >
                  <McpIncludeIcon iconUrl={server.iconUrl} />
                  <div className="min-w-20 flex-1">
                    <IncludeText
                      name={server.title || server.name}
                      kind="MCP Server"
                      description={server.description}
                    />
                  </div>
                  {plugin.installed && state.label !== "Included" && (
                    <StatusBadge tone={state.tone} icon={state.icon}>{state.label}</StatusBadge>
                  )}
                  {plugin.installed && state.action && (!isClaude || (plugin.enabled && server.terminalLogin)) && (
                    <Button
                      className="ml-auto"
                      variant="secondary"
                      disabled={isClaude && (controlsBusy || isFetching)}
                      isLoading={isOAuthPending(server.name)}
                      onClick={() => connectServer(server)}
                    >
                      {state.action}
                    </Button>
                  )}
                </div>
              );
            })}
            {detail.skills.map((skill) => (
              <div
                key={skill.name}
                className="flex items-center gap-3 py-3"
              >
                <div className="size-7 rounded-lg bg-primary-200/60 dark:bg-primary/10 flex items-center justify-center shrink-0">
                  <Sparkles aria-hidden="true" className="size-4 text-primary-800 dark:text-primary-200" />
                </div>
                <div className="min-w-0">
                  <IncludeText
                    name={skill.displayName || formatIncludeName(skill.name)}
                    kind="Skill"
                    description={skill.shortDescription || skill.description}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTerminal && (
        <div
          key={activeTerminal.id}
          ref={terminalRef}
          className="grid grid-rows-[1fr] pb-8 opacity-100 transition-[grid-template-rows,opacity,padding-bottom] duration-300 ease-out motion-reduce:transition-none starting:grid-rows-[0fr] starting:pb-0 starting:opacity-0"
        >
          <div className="min-h-0 overflow-clip">
            <TerminalSection
              id={activeTerminal.id}
              isOpen
              panel
              title={activeTerminal.title}
              rootPath={activeTerminal.cwd}
              pendingCommand={activeTerminal.pendingCommand}
              onPendingCommandSent={() => setTerminal((current) =>
                current?.id === activeTerminal.id ? { ...current, pendingCommand: null } : current)}
              onExit={onTerminalExit}
              onClose={closeTerminal}
            />
          </div>
        </div>
      )}

      {/* Capabilities */}
      {iface?.capabilities && iface.capabilities.length > 0 && (
        <div className="mb-8">
          <Heading3 className="mb-3">Capabilities</Heading3>
          <div className="flex flex-wrap gap-2">
            {iface.capabilities.map((cap) => (
              <Text
                key={cap}
                as="span"
                size="xs"
                tone="muted"
                weight="medium"
                className="px-3 py-1 rounded-full bg-primary-200/60 dark:bg-primary/10"
              >
                {cap}
              </Text>
            ))}
          </div>
        </div>
      )}

      {/* Starter prompts */}
      {iface?.defaultPrompt && iface.defaultPrompt.length > 0 && (
        <div className="mb-8">
          <Heading3 className="mb-3">Starter Prompts</Heading3>
          <div className="space-y-2">
            {iface.defaultPrompt.map((prompt, i) => (
              <PromptRow key={i} prompt={prompt} />
            ))}
          </div>
        </div>
      )}

      {/* Information table — hidden entirely when no row has data */}
      {hasInformation && (
        <>
          <Heading3 className="mb-3">Information</Heading3>
          <div className={detailRowsClassName}>
            {info?.category && <InfoRow label="Category" value={info.category} />}
            {info?.developerName && (
              <InfoRow label="Developer" value={info.developerName} />
            )}
            {installCount != null && (
              <InfoRow
                label="Installs"
                value={installCount.toLocaleString("en-US")}
              />
            )}
            {lastUpdated && (
              <InfoRow
                label="Updated"
                value={new Date(lastUpdated).toLocaleDateString("en-US", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })}
              />
            )}
            {installedAt != null && (
              <InfoRow
                label="Installed"
                value={new Date(installedAt * 1000).toLocaleDateString(
                  "en-US",
                  {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  },
                )}
              />
            )}
            {info?.websiteUrl && (
              <InfoRow
                label="Website"
                value={<ExternalLinkValue url={info.websiteUrl} />}
              />
            )}
            {sourceUrl && (
              <InfoRow
                label="Source"
                value={<ExternalLinkValue url={sourceUrl} />}
              />
            )}
            {info?.privacyPolicyUrl && (
              <InfoRow
                label="Privacy Policy"
                value={<ExternalLinkValue url={info.privacyPolicyUrl} label="View" />}
              />
            )}
            {info?.termsOfServiceUrl && (
              <InfoRow
                label="Terms of Service"
                value={<ExternalLinkValue url={info.termsOfServiceUrl} label="View" />}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** External link rendered as its hostname (or a fixed label), opened via window.open. */
function ExternalLinkValue({ url, label }: { url: string; label?: string }) {
  let text = label;
  if (!text) {
    try {
      text = new URL(url).hostname;
    } catch {
      text = url;
    }
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="text-accent hover:underline"
      onClick={(e) => {
        e.preventDefault();
        window.open(url, "_blank");
      }}
    >
      {text}
    </a>
  );
}

/**
 * One entry in a plugin's "Includes" list. Apps, skills, and MCP servers each
 * rendered this by hand; the name, its kind, and the description are one
 * typographic decision, not three.
 */
function IncludeText({
  name,
  kind,
  description,
}: {
  name: string;
  kind: string;
  description?: string | null;
}) {
  return (
    <>
      <Text as="div" weight="medium">
        {name}{" "}
        <Text as="span" size="xs" tone="subtle" weight="normal" className="ml-1">
          {kind}
        </Text>
      </Text>
      {description && (
        <Text as="div" size="xs" tone="subtle" className="truncate">
          {description}
        </Text>
      )}
    </>
  );
}

function PromptRow({ prompt }: { prompt: string }) {
  return (
    <div className="flex items-center gap-2 px-4 py-2.5 sm:px-6 rounded-xl bg-(--glass-fill-surface) group">
      <Text as="span" tone="muted" className="flex-1">
        {prompt}
      </Text>
      <CopyButton
        text={prompt}
        tooltip="Copy"
        copiedTooltip="Copied!"
        variant="bare"
        className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer text-primary-600 dark:text-primary-400 hover:text-primary-700 dark:hover:text-primary-300"
      />
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-3">
      <Text as="span" tone="subtle">
        {label}
      </Text>
      <Text as="span" weight="medium">
        {value}
      </Text>
    </div>
  );
}

const FEATURED_PLUGIN_NAMES = [
  "github",
  "slack",
  "notion",
  "linear",
  "gmail",
  "google-calendar",
  "google-drive",
  "figma",
  "chrome",
  "computer-use"
];
const PLUGIN_PAGE_SIZE = 24;
const PLUGIN_HIGHLIGHT_LIMIT = 6;

// ── Main Component ──

function ProviderPluginCatalog({
  providerId = PROVIDER_IDS.codex,
  selectedPluginId,
  onSelectPlugin,
}: {
  providerId: string;
  selectedPluginId: string | null;
  onSelectPlugin: (pluginId: string | null) => void;
}) {
  const {
    data: pluginData,
    isLoading,
    isFetching,
    error,
    retry,
  } = usePluginCatalog(providerId);
  const mutations = usePluginMutations(providerId);

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [installScope, setInstallScope] = useState<PluginScope>("user");
  const [page, setPage] = useState(1);
  const resultsRef = useRef<HTMLDivElement>(null);
  const changeSearch = (value: string) => { setSearch(value); setPage(1); };

  // Native catalogs can repeat an identity across marketplace entries. Keep
  // the same first entry used by detail lookup, with one shelf item/card per id.
  const { allPlugins, pluginMarketplaces } = useMemo(() => {
    const plugins = new Map<string, PluginInfo>();
    const marketplaces = new Map<string, MarketplaceInfo>();
    for (const marketplace of pluginData?.marketplaces ?? []) {
      for (const plugin of marketplace.plugins) {
        if (!plugins.has(plugin.id)) {
          plugins.set(plugin.id, plugin);
          marketplaces.set(plugin.id, marketplace);
        }
      }
    }
    return { allPlugins: Array.from(plugins.values()), pluginMarketplaces: marketplaces };
  }, [pluginData]);
  const claudeMarketplaces = providerId === PROVIDER_IDS.claude ? pluginMarketplaces : undefined;

  // `plugin/installed` can retain legacy marketplace entries after they have
  // been uninstalled (for example `@openai-curated` after migration to
  // `@openai-curated-remote`). The catalog drives the cards and reflects
  // mutations immediately, so it must also be the shelf's source of truth.
  const installedPlugins = useMemo(
    () => allPlugins.filter((plugin) => plugin.installed),
    [allPlugins],
  );

  // id → rank; the marketplace's featuredPluginIds order is a curated ranking,
  // so keep it instead of falling back to marketplace order.
  const featuredRank = useMemo(() => {
    const rank = new Map<string, number>();
    const fromApi = pluginData?.featuredPluginIds ?? [];
    if (fromApi.length > 0) {
      fromApi.forEach((id, i) => rank.set(id, i));
      return rank;
    }
    for (const p of allPlugins) {
      const name = p.name || p.id.split("@")[0];
      const i = FEATURED_PLUGIN_NAMES.indexOf(name);
      if (i !== -1) rank.set(p.id, i);
    }
    return rank;
  }, [pluginData, allPlugins]);

  // Unique categories
  const categories = useMemo(() => {
    const cats = new Set<string>();
    for (const p of allPlugins) {
      if (p.interface?.category) cats.add(p.interface.category);
    }
    return Array.from(cats).sort();
  }, [allPlugins]);

  // "All" rides on the empty string: a category is only ever a non-empty
  // name (see the Set above), so it can't collide with a real one.
  const categoryOptions = useMemo(
    () => [
      { value: "", label: "All" },
      ...categories.map((cat) => ({ value: cat, label: formatCategory(cat) })),
    ],
    [categories],
  );

  // Filter plugins
  const filteredPlugins = useMemo(() => {
    let result = allPlugins;
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.interface?.displayName?.toLowerCase().includes(q) ||
          p.interface?.shortDescription?.toLowerCase().includes(q) ||
          p.interface?.developerName?.toLowerCase().includes(q),
      );
    }
    if (categoryFilter) {
      result = result.filter((p) => p.interface?.category === categoryFilter);
    }
    return result;
  }, [allPlugins, search, categoryFilter]);

  // Use curated "Featured" when the marketplace provides it, else
  // fall back to the most-installed plugins ("Popular") — useful for Claude,
  // which has no featured list but does report install counts.
  const featured = useMemo(() => {
    const ranked = filteredPlugins
      .filter((p) => featuredRank.has(p.id))
      .sort((a, b) => featuredRank.get(a.id)! - featuredRank.get(b.id)!);
    if (!claudeMarketplaces) return ranked.slice(0, PLUGIN_HIGHLIGHT_LIMIT);

    // The two Anthropic marketplaces can list the same plugin under different
    // IDs. Keep one slot in Featured while the catalog retains both variants.
    const cards = new Map<string, PluginInfo>();
    for (const plugin of ranked) {
      const marketplace = claudeMarketplaces.get(plugin.id)?.name;
      const key = isAnthropicMarketplace(marketplace)
        ? `name:${(plugin.name || plugin.id.split("@")[0]).toLowerCase()}`
        : `id:${plugin.id}`;
      const current = cards.get(key);
      if (!current || (plugin.installed && !current.installed) || (
        plugin.installed === current.installed &&
        marketplace === "claude-plugins-official" &&
        claudeMarketplaces.get(current.id)?.name !== marketplace
      )) {
        cards.set(key, plugin);
      }
    }
    return Array.from(cards.values()).slice(0, PLUGIN_HIGHLIGHT_LIMIT);
  }, [filteredPlugins, featuredRank, claudeMarketplaces]);
  const popular = useMemo(() => {
    if (featuredRank.size > 0) return [];
    return [...filteredPlugins]
      .filter((p) => (p.installs ?? 0) > 0)
      .sort((a, b) => (b.installs ?? 0) - (a.installs ?? 0))
      .slice(0, PLUGIN_HIGHLIGHT_LIMIT);
  }, [filteredPlugins, featuredRank]);
  const highlight = featured.length ? featured : popular;
  const highlightLabel = featured.length ? "Featured" : "Popular";
  const highlightIds = useMemo(() => new Set(highlight.map((p) => p.id)), [highlight]);

  const catalogPlugins = useMemo(() => {
    const groups = new Map<string, PluginInfo[]>();
    for (const p of filteredPlugins) {
      if (highlightIds.has(p.id) && !categoryFilter) continue;
      const cat = p.interface?.category || "Other";
      const list = groups.get(cat) ?? [];
      list.push(p);
      groups.set(cat, list);
    }
    const ordered = Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([, plugins]) => plugins);
    // A broad query can span hundreds of cards. Surface installed matches
    // before pagination while preserving category order within each set.
    if (search) ordered.sort((a, b) => Number(b.installed) - Number(a.installed));
    return ordered;
  }, [filteredPlugins, highlightIds, categoryFilter, search]);

  const pageCount = Math.max(1, Math.ceil(catalogPlugins.length / PLUGIN_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  if (page !== currentPage) setPage(currentPage);
  const grouped = useMemo(() => {
    const groups = new Map<string, PluginInfo[]>();
    const start = (currentPage - 1) * PLUGIN_PAGE_SIZE;
    for (const plugin of catalogPlugins.slice(start, start + PLUGIN_PAGE_SIZE)) {
      const category = plugin.interface?.category || "Other";
      const plugins = groups.get(category) ?? [];
      plugins.push(plugin);
      groups.set(category, plugins);
    }
    return Array.from(groups.entries());
  }, [catalogPlugins, currentPage]);
  const changePage = (next: number) => {
    setPage(next);
    resultsRef.current?.scrollIntoView?.({ block: "start" });
  };

  const selectedPlugin = useMemo(
    () => allPlugins.find((p) => p.id === selectedPluginId) ?? null,
    [allPlugins, selectedPluginId],
  );

  // Find marketplace path for the selected plugin
  const selectedMarketplace = selectedPluginId ? pluginMarketplaces.get(selectedPluginId) : undefined;

  const handleInstall = (pluginId: string) => mutations.perform({ type: "install", pluginId, scope: installScope });
  const handleUninstall = (pluginId: string) => mutations.perform({ type: "uninstall", pluginId });
  const handleToggleEnabled = (pluginId: string, enabled: boolean) => mutations.perform({ type: "setEnabled", pluginId, enabled });
  const handleUpdate = (pluginId: string) => mutations.perform({ type: "update", pluginId });

  if (isLoading || (isFetching && !allPlugins.length)) {
    return (
      <div className="mb-12">
        <InstalledPluginShelf
          plugins={installedPlugins}
          isLoading
          onSelect={onSelectPlugin}
          claudeMarketplaces={claudeMarketplaces}
        />
        <Muted>Loading plugins... This may take a moment on first load.</Muted>
      </div>
    );
  }

  const catalogError = error || pluginData?.remoteSyncError;
  const failure = catalogError ? (
    <div role="alert" className="mb-6 flex items-center gap-3">
      <Muted>{allPlugins.length ? "Failed to refresh plugins" : "Failed to load plugins"} — {extractErrorMessage(catalogError, "Unknown error")}</Muted>
      <Button variant="secondary" disabled={isFetching} onClick={retry}>Retry</Button>
    </div>
  ) : null;
  if (failure && !allPlugins.length) return failure;

  // Detail view
  if (selectedPlugin) {
    const pending = mutations.pending(selectedPlugin.id)?.type;
    return (
      <PluginDetail
        key={selectedPlugin.id}
        plugin={selectedPlugin}
        providerId={providerId}
        marketplace={claudeMarketplaces ? selectedMarketplace?.name : undefined}
        marketplacePath={selectedMarketplace?.path ?? ""}
        onBack={() => onSelectPlugin(null)}
        onInstall={() => handleInstall(selectedPlugin.id)}
        onUninstall={() => handleUninstall(selectedPlugin.id)}
        onToggleEnabled={() => handleToggleEnabled(selectedPlugin.id, !selectedPlugin.enabled)}
        onUpdate={() => handleUpdate(selectedPlugin.id)}
        installScope={installScope}
        onScopeChange={setInstallScope}
        isBusy={Boolean(pending)}
        isInstalling={pending === "install" || pending === "uninstall"}
        isToggling={pending === "setEnabled"}
        isUpdating={pending === "update"}
      />
    );
  }

  // List view
  return (
    <div className="@container mb-12">
      <InstalledPluginShelf
        plugins={installedPlugins}
        isLoading={isLoading}
        onSelect={onSelectPlugin}
        claudeMarketplaces={claudeMarketplaces}
      />

      {failure}
      {/* Category filter + search */}
      <div className="flex flex-col gap-3 mb-6 md:flex-row md:items-center md:justify-between md:gap-4">
        <HorizontalFadeScroller
          className="min-w-0 flex-1"
          contentClassName="w-max"
        >
          <SegmentedTabs
            value={categoryFilter ?? ""}
            onChange={(next) => { setCategoryFilter(next || null); setPage(1); }}
            options={categoryOptions}
            variant="plain"
            indicatorClassName="bg-none bg-primary-200 dark:bg-primary-800"
            semantics="radiogroup"
            aria-label="Plugin category"
          />
        </HorizontalFadeScroller>
        <div className="relative w-full md:w-56 md:shrink-0">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-primary-600 dark:text-primary-400 pointer-events-none" />
          <Input
            type="text"
            value={search}
            onChange={(e) => changeSearch(e.target.value)}
            onKeyDown={(e) => {
              // Escape clears the filter rather than bubbling out of the page.
              if (e.key === "Escape" && search) {
                e.preventDefault();
                e.stopPropagation();
                changeSearch("");
              }
            }}
            placeholder="Search plugins..."
            aria-label="Search plugins"
            className={`bg-primary-200/55 pl-8 py-1.5 placeholder:text-primary-600 dark:bg-primary-900 ${search ? "pr-8" : ""}`}
          />
          {search && (
            <Button
              variant="icon" iconSize="sm"
              onClick={() => changeSearch("")}
              title="Clear search"
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2"
            >
              <Close className="size-3" />
            </Button>
          )}
        </div>
      </div>

      {/* Featured / Popular in curated order */}
      {highlight.length > 0 && !categoryFilter && (
        <section className="my-12" aria-label={highlightLabel}>
          <Body weight="medium" className="mb-3">
            {highlightLabel}
          </Body>
          <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4">
            {highlight.map((p) => (
              <PluginCard
                key={p.id}
                compact
                plugin={p}
                marketplace={claudeMarketplaces?.get(p.id)?.name}
                onSelect={() => onSelectPlugin(p.id)}
                onInstall={() => handleInstall(p.id)}
                onUninstall={() => handleUninstall(p.id)}
                isInstalling={Boolean(mutations.pending(p.id))}
              />
            ))}
          </div>
        </section>
      )}

      {/* Grouped by category */}
      <div ref={resultsRef}>
        {grouped.map(([category, plugins]) => (
          <div key={category} className="mb-12">
            <Body weight="medium" className="mb-3">
              {formatCategory(category)}
            </Body>
            <div className="grid grid-cols-1 gap-4 @2xl:grid-cols-2 @2xl:gap-8 @5xl:grid-cols-3">
              {plugins.map((p) => (
                <PluginCard
                  key={p.id}
                  plugin={p}
                  marketplace={claudeMarketplaces?.get(p.id)?.name}
                  onSelect={() => onSelectPlugin(p.id)}
                  onInstall={() => handleInstall(p.id)}
                  onUninstall={() => handleUninstall(p.id)}
                  isInstalling={Boolean(mutations.pending(p.id))}
                />
              ))}
            </div>
          </div>
        ))}

        {pageCount > 1 && (
          <nav aria-label="Plugin pagination" className="flex flex-wrap items-center justify-between gap-4">
            <Text size="s" tone="subtle" role="status" aria-live="polite">
              {(currentPage - 1) * PLUGIN_PAGE_SIZE + 1}–{Math.min(currentPage * PLUGIN_PAGE_SIZE, catalogPlugins.length)} of {catalogPlugins.length} · Page {currentPage} of {pageCount}
            </Text>
            <div className="flex items-center gap-2">
              <Button variant="ghost" disabled={currentPage === 1} onClick={() => changePage(currentPage - 1)}>Previous</Button>
              <Button variant="ghost" disabled={currentPage === pageCount} onClick={() => changePage(currentPage + 1)}>Next</Button>
            </div>
          </nav>
        )}
      </div>

      {filteredPlugins.length === 0 && (
        <div className="text-center py-12">
          <Muted>No plugins found</Muted>
        </div>
      )}
    </div>
  );
}

export default function ProviderPlugins({
  providerId = PROVIDER_IDS.codex,
}: {
  providerId?: string;
} = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const onSelectPlugin = useCallback((pluginId: string | null) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (pluginId) next.set("plugin", pluginId);
      else next.delete("plugin");
      return next;
    });
  }, [setSearchParams]);
  return <ProviderPluginCatalog
    key={providerId}
    providerId={providerId}
    selectedPluginId={searchParams.get("plugin")}
    onSelectPlugin={onSelectPlugin}
  />;
}
