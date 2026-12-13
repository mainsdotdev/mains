import type { CSSProperties, MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui";
import {
  AssistantSteps,
  Bridge,
  Home,
  Plugin,
  Question,
  Settings,
  Task,
} from "@/components/ui/icons";
import { Clock, Globe } from "@/components/ui/icons/space";
import { RealtimeVoiceDock } from "@/features/workspace/components/realtime-voice-dock";
import { useResolvedAppTheme } from "@/hooks/use-app-theme";
import { useIsDarkMode } from "@/hooks/use-is-dark-mode";
import type { Space } from "@/lib/redux/api";
import { isSettingsRoute, isWorkspaceRoute } from "@/lib/layout";
import { isElectron } from "@/lib/platform";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import SpaceSelector from "./space-selector";
import { useMcpAppExtensions } from "@/hooks/use-mcp-app-extensions";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { McpAppRail } from "./mcp-app-rail";
import { InstalledAppsMenu } from "./installed-apps-menu";
import { useAppSelector } from "@/lib/redux/hooks";
import { useNavRailReveal } from "./use-nav-rail-reveal";

interface NavigationRailProps {
  showTasks: boolean;
  pluginsAvailable: boolean;
  atlasAvailable: boolean;
  spaces: Space[];
  activeSpaceId: string | null;
  onHomeClick: () => void;
  onAtlasClick?: () => void;
  onSpaceChange: (spaceId: string) => void;
  onSettingsClick: () => void;
  onHelpClick: (event: MouseEvent) => void;
  helpMenuOpen: boolean;
}

export function NavigationRail({
  showTasks,
  pluginsAvailable,
  spaces,
  activeSpaceId,
  onHomeClick,
  onAtlasClick,
  onSpaceChange,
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
  const destinations: Array<{
    label: string; path: string; Icon: typeof Plugin; disabled?: boolean;
  }> = [
    { label: "Mates", path: "/assistants", Icon: AssistantSteps },
    { label: "Atlas", path: "/atlas", Icon: Globe },
    {
      label: "Plugins",
      path: "/plugins",
      Icon: Plugin,
      disabled: !pluginsAvailable,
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
        {destinations.map(({ label, path, Icon, disabled }) => {
          const active = pathname === path || pathname.startsWith(`${path}/`);
          return (
            <Button
              key={path}
              variant="bare"
              className={buttonClass(active)}
              tooltip={disabled ? "Not available for this agent yet." : label}
              tooltipPosition="right"
              aria-label={label}
              aria-current={active ? "page" : undefined}
              disabled={disabled}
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
            </Button>
          );
        })}
        {isElectron && <InstalledAppsMenu buttonClass={buttonClass} />}
        {appExtensions.length > 0 && <McpAppRail entries={appExtensions} buttonClass={buttonClass} />}
      </nav>

      <div className="mt-auto flex min-h-0 flex-col items-center gap-1">
        {/* An auto-hidden rail would hide a live call; App floats the dock instead. */}
        {!autoHide && <RealtimeVoiceDock />}
        {spaces.length > 0 && (
          <div className="mt-1 flex min-h-0 max-h-[35vh] flex-col items-center">
            <SpaceSelector
              spaces={spaces}
              activeSpaceId={homeActive ? activeSpaceId : null}
              onSpaceChange={onSpaceChange}
              orientation="vertical"
            />
            <div
              className="mt-2 w-8 shrink-0 border-b border-primary-300/50 dark:border-primary-800"
              aria-hidden="true"
            />
          </div>
        )}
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
