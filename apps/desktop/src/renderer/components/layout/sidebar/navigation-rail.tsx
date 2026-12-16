import type { CSSProperties, MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui";
import {
  AssistantSteps,
  Bridge,
  Home,
  Playbooks,
  Plugin,
  Question,
  Settings,
  Task,
} from "@/components/ui/icons";
import { Clock, Globe } from "@/components/ui/icons/space";
import { needsPlaybookReview, PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { RealtimeVoiceDock } from "@/features/workspace/components/realtime-voice-dock";
import { useResolvedAppTheme } from "@/hooks/use-app-theme";
import { useIsDarkMode } from "@/hooks/use-is-dark-mode";
import { isSettingsRoute, isWorkspaceRoute } from "@/lib/layout";
import { isElectron } from "@/lib/platform";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { useMcpAppExtensions } from "@/hooks/use-mcp-app-extensions";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { McpAppRail } from "./mcp-app-rail";
import { InstalledAppsMenu } from "./installed-apps-menu";
import { useAppSelector } from "@/lib/redux/hooks";
import { useGetPlaybooksQuery, usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { useNavRailReveal } from "./use-nav-rail-reveal";

interface NavigationRailProps {
  showTasks: boolean;
  pluginsDisabledReason?: string;
  onHomeClick: () => void;
  onAtlasClick?: () => void;
  onSettingsClick: () => void;
  onHelpClick: (event: MouseEvent) => void;
  helpMenuOpen: boolean;
}

export function NavigationRail({
  showTasks,
  pluginsDisabledReason,
  onHomeClick,
  onAtlasClick,
  onSettingsClick,
  onHelpClick,
  helpMenuOpen,
}: NavigationRailProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const appTheme = useResolvedAppTheme();
  const isDarkMode = useIsDarkMode();
  const autoHide = useAppSelector((state) => state.appSettings.navRailAutoHide === true);
  const { railRef, revealed, edgeProps, railProps } = useNavRailReveal({
    enabled: autoHide,
    keepOpen: helpMenuOpen,
  });
  // A rail that slides over the content needs its own surface; the window's
  // translucency only shows through the column the layout reserves for it.
  const translucent = appTheme[isDarkMode ? "dark" : "light"].translucent && !autoHide;
  const settingsShortcut = keyboardShortcutLabel(
    useKeyboardShortcutBinding("app.openSettings"),
  );
  const appPanel = useMcpAppPanel();
  const homeActive = isWorkspaceRoute(pathname) && !appPanel?.isOpen;
  const settingsActive = isSettingsRoute(pathname);
  const { entries: appExtensions } = useMcpAppExtensions();
  const { currentData: supportsPlaybooks } = usePlaybookSupportQuery();
  const { reviewCount } = useGetPlaybooksQuery(undefined, {
    skip: !supportsPlaybooks,
    selectFromResult: ({ currentData }) => ({ reviewCount: currentData?.filter(needsPlaybookReview).length ?? 0 }),
  });
  const destinations: Array<{
    label: string; path: string; Icon: typeof Plugin; disabledReason?: string; badge?: number;
  }> = [
    { label: "Mates", path: "/assistants", Icon: AssistantSteps },
    ...(supportsPlaybooks ? [{ label: "Playbooks", path: PLAYBOOKS_PATH, Icon: Playbooks, badge: reviewCount }] : []),
    { label: "Atlas", path: "/atlas", Icon: Globe },
    {
      label: "Plugins",
      path: "/plugins",
      Icon: Plugin,
      disabledReason: pluginsDisabledReason,
    },
    ...(showTasks ? [{ label: "Tasks", path: "/tasks", Icon: Task }] : []),
    { label: "Pulse", path: "/pulse", Icon: Clock },
    { label: "Bridge", path: "/bridge", Icon: Bridge },
  ];
  const buttonClass = (active: boolean) =>
    `flex size-8 shrink-0 items-center justify-center rounded-xl transition-colors ${
      active
        ? ` text-primary-800  ${translucent ? " dark:bg-primary/5 bg-primary/50 " :" dark:bg-primary-800 bg-primary-200/50 "}  dark:text-primary`
        : "text-primary-600 hover:bg-primary-300/20 dark:text-primary-400 dark:hover:bg-primary/10"
    }`;

  return (
    <>
    {autoHide && (
      // The left window edge, below the titlebar: resting the pointer here slides the rail in.
      <div
        aria-hidden
        data-nav-rail-edge=""
        className="fixed bottom-0 left-0 z-(--z-panel) w-2"
        style={{ top: "var(--shell-content-top)", WebkitAppRegion: "no-drag" } as CSSProperties}
        {...edgeProps}
      />
    )}
    <aside
      ref={railRef}
      className={`fixed inset-y-0 left-0 z-(--z-panel) flex flex-col items-center overflow-hidden overscroll-none mt-(--shell-content-top) mb-1.25 mx-1.25 p-1.5 rounded-2xl ${translucent ? "bg-transparent" : "dark:bg-primary-950 bg-primary"} ${
        autoHide
          ? "shadow-lg ring-1 ring-primary-300/50 dark:ring-primary-800 transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none"
          : ""
      }`}
      style={
        {
          width: "var(--nav-rail-size)",
          WebkitAppRegion: "no-drag",
          ...(autoHide && {
            transform: revealed ? "translate3d(0,0,0)" : "translate3d(calc(-100% - 1.5rem),0,0)",
            opacity: revealed ? 1 : 0,
          }),
        } as CSSProperties
      }
      aria-label="Primary navigation"
      data-auto-hide={autoHide || undefined}
      data-revealed={autoHide ? revealed : undefined}
      {...railProps}
    >
      <nav className="scroll-bounce flex min-h-0 flex-col items-center gap-2 overflow-y-auto" aria-label="Pages">
        <Button
          variant="bare"
          className={buttonClass(homeActive)}
          tooltip="Home"
          tooltipPosition="right"
          aria-label="Home"
          aria-current={homeActive ? "page" : undefined}
          onClick={() => {
            appPanel?.close();
            onHomeClick();
          }}
        >
          <Home className="size-5" filled={homeActive} aria-hidden />
        </Button>
        {destinations.map(({ label, path, Icon, disabledReason, badge }) => {
          const active = !disabledReason && (pathname === path || pathname.startsWith(`${path}/`));
          const description = badge ? `${badge} awaiting review` : undefined;
          return (
            <Button
              key={path}
              variant="bare"
              className={`relative ${buttonClass(active)}`}
              tooltip={disabledReason ?? (description ? `${label} · ${description}` : label)}
              tooltipPosition="right"
              aria-label={label}
              aria-description={description}
              aria-current={active ? "page" : undefined}
              disabled={!!disabledReason}
              onClick={() => {
                appPanel?.close();
                if (path === "/atlas" && onAtlasClick) onAtlasClick();
                else navigate(path);
              }}
            >
              <Icon
                className={`size-5 ${label === "Plugins" ? "-rotate-45" : ""}`}
                filled={active}
                aria-hidden
              />
              {!!badge && (
                <span aria-hidden className="absolute -right-0.5 -top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-accent px-0.5 text-[10px] font-medium leading-none text-accent-foreground">
                  {badge > 9 ? "9+" : badge}
                </span>
              )}
            </Button>
          );
        })}
        {isElectron && <InstalledAppsMenu buttonClass={buttonClass} />}
        {appExtensions.length > 0 && <McpAppRail entries={appExtensions} buttonClass={buttonClass} />}
      </nav>

      <div className="mt-auto flex min-h-0 flex-col items-center gap-1">
        {/* An auto-hidden rail would hide a live call; App floats the dock instead. */}
        {!autoHide && <RealtimeVoiceDock />}
        <Button
          variant="bare"
          className={buttonClass(false)}
          tooltip="Help & Resources"
          tooltipPosition="right"
          aria-label="Help & Resources"
          aria-haspopup="menu"
          aria-expanded={helpMenuOpen}
          onClick={onHelpClick}
        >
          <Question className="size-4.5" aria-hidden />
        </Button>
        <Button
          variant="bare"
          className={buttonClass(settingsActive)}
          tooltip="Settings"
          tooltipShortcut={settingsShortcut}
          tooltipPosition="right"
          aria-label="Settings"
          aria-current={settingsActive ? "page" : undefined}
          onClick={onSettingsClick}
        >
          <Settings className="size-4.5" filled={settingsActive} aria-hidden />
        </Button>
      </div>
    </aside>
    </>
  );
}
