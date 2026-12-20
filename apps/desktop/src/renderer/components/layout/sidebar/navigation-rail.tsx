import { useRef, useState, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ActionDropdown, Button } from "@/components/ui";
import {
  AssistantSteps,
  Bridge,
  Home,
  Mains,
  Option,
  Playbooks,
  Plugin,
  Task,
} from "@/components/ui/icons";
import { Clock, Globe } from "@/components/ui/icons/space";
import { needsPlaybookReview, PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { RealtimeVoiceDock } from "@/features/workspace/components/realtime-voice-dock";
import { isWorkspaceRoute } from "@/lib/layout";
import { isElectron } from "@/lib/platform";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { McpAppRail } from "./mcp-app-rail";
import { InstalledAppsMenu } from "./installed-apps-menu";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setNavRailAutoHide } from "@/lib/redux/slices/appSettingsSlice";
import { useGetPlaybooksQuery, usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { useNavRailReveal } from "./use-nav-rail-reveal";
import { useNavigationRailGlass } from "./use-navigation-rail-glass";

interface NavigationRailProps {
  sidebarVisible: boolean;
  showTasks: boolean;
  showMcpApps?: boolean;
  pluginsDisabledReason?: string;
  onHomeClick: () => void;
  onAtlasClick?: () => void;
}

export function NavigationRail({
  sidebarVisible,
  showTasks,
  showMcpApps = false,
  pluginsDisabledReason,
  onHomeClick,
  onAtlasClick,
}: NavigationRailProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const dispatch = useAppDispatch();
  const autoHide = useAppSelector((state) => state.appSettings.navRailAutoHide === true);
  const optionsRef = useRef<HTMLButtonElement>(null);
  const [optionsPosition, setOptionsPosition] = useState<{ x: number; y: number; anchorTop: number } | null>(null);
  const { railRef, revealed, edgeProps, railProps } = useNavRailReveal(autoHide);
  const navRef = useRef<HTMLElement>(null);
  useNavigationRailGlass(navRef, !autoHide || revealed);
  const appPanel = useMcpAppPanel();
  const homeActive = isWorkspaceRoute(pathname) && !appPanel?.isOpen;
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
    `flex size-8.5 shrink-0 items-center justify-center rounded-xl transition-colors ${
      active
        ? "bg-primary-200/65 text-primary-800 dark:bg-primary/12 dark:text-primary"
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
        <div
          aria-hidden={!sidebarVisible}
          className="row-start-1 mt-1 grid h-8 place-items-center self-start transition-opacity duration-150 ease-out motion-reduce:transition-none"
          style={{ opacity: sidebarVisible ? 1 : 0 }}
        >
          <Mains role="img" aria-label="Mains" className="size-4.75 text-primary-800 dark:text-primary-200" />
        </div>
      )}
      <nav
        ref={navRef}
        data-pinned-nav-rail={autoHide ? undefined : ""}
        className="nav-rail-glass pointer-events-auto row-start-2 flex min-h-0 flex-col items-center rounded-full"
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
          {showMcpApps && <McpAppRail buttonClass={buttonClass} />}
          <Button
            ref={optionsRef}
            variant="bare"
            className={buttonClass(!!optionsPosition)}
            tooltip="Rail options"
            tooltipPosition="right"
            aria-label="Rail options"
            aria-haspopup="menu"
            aria-expanded={!!optionsPosition}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setOptionsPosition(optionsPosition ? null : { x: rect.right + 8, y: rect.top, anchorTop: rect.top });
            }}
          >
            <Option className="size-5.25" aria-hidden />
          </Button>
          {optionsPosition && (
            <ActionDropdown
              label="Rail options"
              position={optionsPosition}
              triggerRef={optionsRef}
              aboveBrowser
              surface="solid"
              minWidth={144}
              onClose={() => setOptionsPosition(null)}
              items={[{
                label: "Auto Hide",
                selected: autoHide,
                multiple: true,
                onSelect: () => {
                  setOptionsPosition(null);
                  dispatch(setNavRailAutoHide(!autoHide));
                },
              }]}
            />
          )}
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
