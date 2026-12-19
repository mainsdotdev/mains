import { useState } from "react";
import { Button, TabStrip } from "@/components/ui";
import { AppWindow, Plus, Web } from "@/components/ui/icons";
import { PreviewPanelControls } from "@/components/layout/preview-panel-controls";
import { ShellHeader } from "@/components/layout/shell-header";
import { useShellHeaderChrome } from "@/hooks/use-shell-header-chrome";
import { useHtmlAppIcon } from "@/hooks/use-html-app-icon";
import { isMacDesktop } from "@/lib/platform/platform";
import { proxiedImageSrc } from "@/lib/proxied-image-src";
import { cn } from "@/lib/cn";
import { BaseTab } from "./base-tab";

export interface BrowserTabViewModel {
  tabId: string;
  url: string;
  title: string;
  faviconUrl: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  isCrashed: boolean;
  isHtmlPreview?: true;
  isHtmlAppUpdate?: true;
  zoomFactor: number;
  deviceEmulation: BrowserDeviceEmulationViewModel;
}

export type BrowserDevicePresetId =
  | "responsive"
  | "iphone-se"
  | "iphone-14-pro"
  | "iphone-14-pro-max"
  | "pixel-7"
  | "galaxy-s20-ultra"
  | "surface-duo"
  | "ipad-mini"
  | "ipad-air"
  | "nest-hub";

export interface BrowserDeviceEmulationViewModel {
  enabled: boolean;
  presetId: BrowserDevicePresetId;
  width: number;
  height: number;
  deviceScaleFactor: number;
  scale: number;
}

interface BrowserTabStripProps {
  tabs: BrowserTabViewModel[];
  activeTabId: string;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onCreate: () => void;
  onClosePanel: () => void;
  isExpanded: boolean;
  sidebarCollapsed?: boolean;
  onToggleExpanded?: () => void;
  reserveLayoutControls?: boolean;
  newTabShortcutLabel?: string;
  closeTabShortcutLabel?: string;
  inMainHeader?: boolean;
}

export function BrowserTabIcon({
  tabId,
  faviconUrl,
  isLoading,
  isCrashed,
  isHtmlPreview,
  fallbackIcon = Web,
  className,
}: Pick<BrowserTabViewModel, "tabId" | "faviconUrl" | "isLoading" | "isCrashed" | "isHtmlPreview"> & {
  fallbackIcon?: typeof Web;
  className?: string;
}) {
  const appIcon = useHtmlAppIcon(isHtmlPreview ? { tabId } : null, !isLoading);
  const src = isHtmlPreview ? appIcon : proxiedImageSrc(faviconUrl, isMacDesktop ? "favicon" : "proxy");
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src && failedSrc !== src) {
    return (
      <img
        crossOrigin={src.startsWith("mains-img://favicon?") ? "anonymous" : undefined}
        src={src}
        alt=""
        aria-hidden="true"
        draggable={false}
        onError={() => setFailedSrc(src)}
        className={cn("size-4 shrink-0 rounded-[3px] object-contain", isLoading && "animate-pulse opacity-60", className)}
      />
    );
  }

  const Icon = isHtmlPreview ? AppWindow : fallbackIcon;
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-4 shrink-0", isCrashed && "text-danger", isLoading && "animate-pulse", className)}
    />
  );
}

export function BrowserTabStrip({
  tabs,
  activeTabId,
  onActivate,
  onClose,
  onCreate,
  onClosePanel,
  isExpanded,
  sidebarCollapsed,
  onToggleExpanded,
  reserveLayoutControls,
  newTabShortcutLabel,
  closeTabShortcutLabel,
  inMainHeader,
}: BrowserTabStripProps) {
  const { headerInsetLeft } = useShellHeaderChrome(sidebarCollapsed);
  const reserveHeaderInset = isExpanded && !inMainHeader && !!headerInsetLeft;

  return (
    <ShellHeader
      paddingLeft={reserveHeaderInset ? headerInsetLeft : undefined}
      reserveWindowControls={reserveLayoutControls && !inMainHeader}
      // The main header already reserves the globe. pr-2 here would slide Restore left of Expand.
      className={inMainHeader ? "pr-0" : undefined}
      actions={<PreviewPanelControls label="browser" isExpanded={isExpanded}
        onToggleExpanded={onToggleExpanded} onClose={reserveLayoutControls ? undefined : onClosePanel} />}
    >
      <TabStrip
        activeKey={activeTabId}
        role="tablist"
        aria-label="Browser tabs"
        createAction={<Button variant="icon" onClick={onCreate} tooltip="New tab" tooltipShortcut={newTabShortcutLabel}
          tooltipPosition="bottom-left" aria-label="New browser tab" className="p-1! rounded-lg hover:bg-primary/5!"><Plus className="size-4" /></Button>}
      >
        {tabs.map((tab) => {
          const active = tab.tabId === activeTabId;
          const title = tab.title || "New tab";
          return (
            <BaseTab
              key={tab.tabId}
              isActive={active}
              role="tab"
              ariaLabel={title}
              onClick={() => onActivate(tab.tabId)}
              icon={<BrowserTabIcon {...tab} />}
              label={title}
              tooltip={title}
              closeLabel={`Close ${title}`}
              closeShortcut={closeTabShortcutLabel}
              onClose={(event) => {
                event.stopPropagation();
                onClose(tab.tabId);
              }}
            />
          );
        })}
      </TabStrip>
    </ShellHeader>
  );
}
