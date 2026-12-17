import { useEffect, useId, useRef, useState } from "react";
import type { HtmlAppEditorId } from "@mains/contracts/html-apps";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { InstalledHtmlApp } from "../../../../shared/html-apps";
import { Alert, Button, DropdownMenu, DropdownMenuItem, DropdownMenuSub, Tooltip, toast } from "@/components/ui";
import { AppWindow, Codex, Option, Settings, Trash } from "@/components/ui/icons";
import { Claude } from "@/components/ui/icons/space";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { cn } from "@/lib/cn";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setInstalledAppsHintSeen } from "@/lib/redux/slices/appSettingsSlice";
import { InstalledAppAppearance } from "./installed-app-appearance";

const FIRST_INSTALL_HIGHLIGHT_MS = 3000;

export function InstalledAppsMenu({ buttonClass }: { buttonClass: (active: boolean) => string }) {
  const triggerId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const api = window.api?.htmlApps;
  const dispatch = useAppDispatch();
  const highlightSeen = useAppSelector((state) => state.appSettings.installedAppsHintSeen === true);
  const [position, setPosition] = useState<{ x: number; y: number; anchorTop: number } | null>(null);
  const [apps, setApps] = useState<InstalledHtmlApp[]>([]);
  const [customizing, setCustomizing] = useState<InstalledHtmlApp | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<InstalledHtmlApp | null>(null);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const isOpen = position !== null && apps.length > 0;
  const highlight = apps.length > 0 && !highlightSeen;
  useSuppressBrowserView(isOpen);

  useEffect(() => {
    if (!api) return;
    let latest = 0;
    const refresh = async () => {
      const request = ++latest;
      const response = await api.list().catch(() => null);
      if (request !== latest || !response?.success) return;

      setApps(response.data);
      if (!response.data.length) {
        setPosition(null);
        setCustomizing(null);
      }
    };
    const unsubscribe = api.onIconsChanged?.(refresh);
    window.addEventListener("focus", refresh);
    void refresh();
    return () => {
      latest++;
      unsubscribe?.();
      window.removeEventListener("focus", refresh);
    };
  }, [api]);

  useEffect(() => {
    if (!highlight) return;
    let timer: number | undefined;
    const pause = () => window.clearTimeout(timer);
    const resume = () => {
      pause();
      // Installing opens a separate window. Leave the highlight visible on return.
      if (document.hasFocus()) {
        timer = window.setTimeout(() => dispatch(setInstalledAppsHintSeen(true)), FIRST_INSTALL_HIGHLIGHT_MS);
      }
    };
    window.addEventListener("focus", resume);
    window.addEventListener("blur", pause);
    resume();
    return () => {
      pause();
      window.removeEventListener("focus", resume);
      window.removeEventListener("blur", pause);
    };
  }, [dispatch, highlight]);

  if (!api || !apps.length) return null;

  async function openApp(id: string) {
    setPosition(null);
    try {
      const response = await window.api.htmlApps.open(id);
      if (!response.success) toast.error(response.error);
    } catch {
      toast.error("Could not open the installed app.");
    }
  }

  async function editApp(id: string, provider: HtmlAppEditorId) {
    setPosition(null);
    try {
      const response = await window.api.htmlApps.edit(id, provider);
      if (!response.success) toast.error(response.error);
    } catch {
      toast.error("Could not start the app edit.");
    }
  }

  async function uninstallApp() {
    if (!uninstallTarget || isUninstalling) return;
    setIsUninstalling(true);
    try {
      if (!window.api.htmlApps.uninstall) {
        toast.error("Restart Mains to uninstall this app.");
        return;
      }
      const response = await window.api.htmlApps.uninstall(uninstallTarget.id);
      if (!response.success) toast.error(response.error);
    } catch {
      toast.error("Could not uninstall the app.");
    } finally {
      setUninstallTarget(null);
      setIsUninstalling(false);
    }
  }

  return (
    <>
      <Tooltip position="right" content="Installed apps" hideOnClick className="motion-reduce:transition-none">
        <Button id={triggerId} ref={triggerRef} variant="bare"
          className={cn(buttonClass(isOpen), "motion-reduce:transition-none",
            highlight && "bg-accent/20 text-accent hover:bg-accent/25 dark:text-accent dark:hover:bg-accent/25")}
          data-highlighted={highlight || undefined}
          aria-label="Installed apps"
          aria-haspopup="menu" aria-expanded={isOpen}
          onMouseDown={(event) => { if (isOpen) event.stopPropagation(); }}
          onClick={(event) => {
            if (isOpen) { setPosition(null); return; }
            const rect = event.currentTarget.getBoundingClientRect();
            if (highlight) dispatch(setInstalledAppsHintSeen(true));
            setPosition({ x: rect.right + 8, y: rect.top, anchorTop: rect.top });
          }}>
          <AppWindow className="size-5.25" aria-hidden />
        </Button>
      </Tooltip>
      <DropdownMenu isOpen={isOpen} aria-labelledby={triggerId} surface="solid"
        position={position ?? { x: 0, y: 0 }} onClose={() => setPosition(null)} minWidth={255}
        className="ring-1 ring-primary-300/50 dark:ring-primary-800">
        <div className="max-h-[min(60vh,24rem)] overflow-y-auto overscroll-contain">
          {apps.map((installed) => (
            <InstalledAppRow key={installed.id} app={installed}
              onOpen={() => void openApp(installed.id)}
              onEdit={(provider) => void editApp(installed.id, provider)}
              onCustomize={() => { setPosition(null); setCustomizing(installed); }}
              onUninstall={() => { setPosition(null); setUninstallTarget(installed); }} />
          ))}
        </div>
      </DropdownMenu>
      {customizing && <InstalledAppAppearance app={customizing} onClose={() => setCustomizing(null)} />}
      {uninstallTarget && <Alert isOpen title={`Uninstall ${uninstallTarget.name}?`}
        description="This uninstalls the app and clears its local data on this device. The installed app files move to the Trash."
        primaryButtonText="Uninstall" secondaryButtonText="Cancel" primaryButtonVariant="danger"
        isPrimaryLoading={isUninstalling} returnFocusRef={triggerRef}
        onPrimary={() => void uninstallApp()} onSecondary={() => setUninstallTarget(null)} />}
    </>
  );
}

function InstalledAppRow({ app: { name, icon, defaultIcon }, onOpen, onEdit, onCustomize, onUninstall }: {
  app: InstalledHtmlApp;
  onOpen: () => void;
  onEdit: (provider: HtmlAppEditorId) => void;
  onCustomize: () => void;
  onUninstall: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <DropdownMenuItem className="min-w-0 flex-1" onClick={onOpen}>
        <img src={icon ?? defaultIcon} alt="" className="size-5 shrink-0 rounded object-contain" />
        <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      </DropdownMenuItem>
      <DropdownMenuSub
        showChevron={false}
        className="size-7 shrink-0 justify-center p-0"
        label={<><Option className="size-4" aria-hidden /><span className="sr-only">Options for {name}</span></>}
      >
        <DropdownMenuItem onClick={() => onEdit(PROVIDER_IDS.codex)}>
          <Codex className="size-3.5" aria-hidden />
          <span>Edit in Codex</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onEdit(PROVIDER_IDS.claude)}>
          <Claude className="size-3.5" aria-hidden />
          <span>Edit in Claude</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onCustomize}>
          <Settings className="size-3.5" aria-hidden />
          <span>App settings</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onUninstall} variant="danger">
          <Trash className="size-3.5" aria-hidden />
          <span>Uninstall app</span>
        </DropdownMenuItem>
      </DropdownMenuSub>
    </div>
  );
}
