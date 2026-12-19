import { useRef, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui";
import {
  AssistantSteps,
  Bridge,
  Home,
  Mains,
  Playbooks,
  Plugin,
  Task,
} from "@/components/ui/icons";
import { Clock, Globe } from "@/components/ui/icons/space";
import { needsPlaybookReview, PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { RealtimeVoiceDock } from "@/features/workspace/components/realtime-voice-dock";
import { useResolvedAppTheme } from "@/hooks/use-app-theme";
import { useIsDarkMode } from "@/hooks/use-is-dark-mode";
import { isWorkspaceRoute } from "@/lib/layout";
import { isElectron } from "@/lib/platform";
import { useMcpAppExtensions } from "@/hooks/use-mcp-app-extensions";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { McpAppRail } from "./mcp-app-rail";
import { InstalledAppsMenu } from "./installed-apps-menu";
import { useAppSelector } from "@/lib/redux/hooks";
import { useGetPlaybooksQuery, usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { useNavRailReveal } from "./use-nav-rail-reveal";
import { useNavigationRailGlass } from "./use-navigation-rail-glass";

interface NavigationRailProps {
  showTasks: boolean;
  pluginsDisabledReason?: string;
  onHomeClick: () => void;
  onAtlasClick?: () => void;
}

export function NavigationRail({
  showTasks,
  pluginsDisabledReason,
  onHomeClick,
  onAtlasClick,
}: NavigationRailProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const appTheme = useResolvedAppTheme();
  const isDarkMode = useIsDarkMode();
  const autoHide = useAppSelector((state) => state.appSettings.navRailAutoHide === true);
  const { railRef, revealed, edgeProps, railProps } = useNavRailReveal(autoHide);
  const navRef = useRef<HTMLElement>(null);
  useNavigationRailGlass(navRef, revealed);
  const translucent = appTheme[isDarkMode ? "dark" : "light"].translucent;
  const appPanel = useMcpAppPanel();
  const homeActive = isWorkspaceRoute(pathname) && !appPanel?.isOpen;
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
  const selectionFill = autoHide ? "bg-primary-200/65 dark:bg-primary/12" : translucent
    ? "bg-primary/50 dark:bg-primary/5"
    : "bg-primary-200/50 dark:bg-primary-800";
  const buttonClass = (active: boolean) =>
    `flex size-8.5 shrink-0 items-center justify-center rounded-xl transition-colors ${
      active
        ? `${selectionFill} text-primary-800 dark:text-primary`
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
      className={`pointer-events-none fixed inset-y-0 left-(--nav-rail-inset) z-(--z-panel) mt-(--shell-content-top) mb-(--nav-rail-inset) grid w-(--nav-rail-size) grid-cols-1 ${
        // Leave room for the sidebar title and profile when the rail has to scroll.
        autoHide
          ? "grid-rows-[minmax(var(--sidebar-bottom-row-height),1fr)_minmax(0,max-content)_minmax(var(--sidebar-bottom-row-height),1fr)]"
          : "grid-rows-[minmax(min-content,1fr)_minmax(0,max-content)_minmax(min-content,1fr)]"
      } ${
        autoHide ? "transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none" : ""
      }`}
      style={
        {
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
      {!autoHide && (
        <div className="row-start-1 mt-1 grid h-8 place-items-center self-start">
          <Mains role="img" aria-label="Mains" className="size-4.75 text-primary-800 dark:text-primary-200" />
        </div>
      )}
      <nav ref={navRef} className={`pointer-events-auto row-start-2 flex min-h-0 flex-col items-center ${
        autoHide ? "nav-rail-glass rounded-full" : `rounded-2xl ${translucent ? "bg-transparent" : "bg-primary dark:bg-primary-950"}`
      }`}
        aria-label="Pages"
      >
        <div className="noscrollbar scroll-bounce flex w-full min-h-0 flex-col items-center gap-2.25 overflow-y-auto px-1.5 py-2.5">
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
            <Home className="size-5.25" filled={homeActive} aria-hidden />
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
                  className={`size-5.25 ${label === "Plugins" ? "-rotate-45" : ""}`}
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
        </div>
      </nav>

      {/* An auto-hidden rail would hide a live call; App floats the dock instead. */}
      {!autoHide && (
        <div className="row-start-3 flex w-full flex-col items-center self-end pb-(--sidebar-bottom-row-height) *:pointer-events-auto">
          <RealtimeVoiceDock />
        </div>
      )}
    </aside>
    </>
  );
}
