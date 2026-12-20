import { useEffect, useId, useRef, useState } from "react";
import type { HtmlAppEditorId } from "@mains/contracts/html-apps";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { InstalledHtmlApp } from "../../../../shared/html-apps";
import { ActionDropdown, Alert, Button, DropdownMenuItem, DropdownMenuSub, Tooltip, toast } from "@/components/ui";
import { AppWindow, Codex, Option, Settings, Trash } from "@/components/ui/icons";
import { Claude } from "@/components/ui/icons/space";
import { cn } from "@/lib/cn";
import { nativeAppIconPng } from "@/lib/native-control-image";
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

  const rows = isOpen ? apps.map(app => ({
    app, open: () => void openApp(app.id),
    options: [
      { label: "Edit in Codex", symbol: "pencil", Icon: Codex, onSelect: () => void editApp(app.id, PROVIDER_IDS.codex) },
      { label: "Edit in Claude", symbol: "pencil", Icon: Claude, onSelect: () => void editApp(app.id, PROVIDER_IDS.claude) },
      { label: "App settings", symbol: "gearshape", Icon: Settings, onSelect: () => setCustomizing(app) },
      { label: "Uninstall app", symbol: "trash", Icon: Trash, danger: true, onSelect: () => setUninstallTarget(app) },
    ],
  })) : [];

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
      {isOpen && <ActionDropdown label="Installed apps" surface="solid" aboveBrowser triggerRef={triggerRef}
        position={position} onClose={() => setPosition(null)} minWidth={255}
        items={rows.map(({ app, open, options }) => ({
          label: app.name, symbol: "app", nativeIcon: () => nativeAppIconPng(app.icon ?? app.defaultIcon),
          submenu: [
            { label: "Open", symbol: "arrow.up.right.square", onSelect: open },
            { separator: true },
            ...options,
          ],
        }))}
        className="ring-1 ring-primary-300/50 dark:ring-primary-800">
        <div className="max-h-[min(60vh,24rem)] overflow-y-auto overscroll-contain">
          {rows.map(({ app, open, options }) => (
            <div key={app.id} className="flex items-center gap-1">
              <DropdownMenuItem className="min-w-0 flex-1" onClick={open}>
                <img src={app.icon ?? app.defaultIcon} alt="" className="size-5 shrink-0 rounded object-contain" />
                <span className="min-w-0 flex-1 truncate text-left">{app.name}</span>
              </DropdownMenuItem>
              <DropdownMenuSub showChevron={false} className="size-7 shrink-0 justify-center p-0"
                label={<><Option className="size-4" aria-hidden /><span className="sr-only">Options for {app.name}</span></>}>
                {options.map(({ label, Icon, danger, onSelect }) => (
                  <DropdownMenuItem key={label} variant={danger ? "danger" : "default"}
                    onClick={() => { setPosition(null); onSelect(); }}>
                    <Icon className="size-3.5" aria-hidden />
                    <span>{label}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSub>
            </div>
          ))}
        </div>
      </ActionDropdown>}
      {customizing && <InstalledAppAppearance app={customizing} onClose={() => setCustomizing(null)} />}
      {uninstallTarget && <Alert isOpen title={`Uninstall ${uninstallTarget.name}?`}
        description="This uninstalls the app and clears its local data on this device. The installed app files move to the Trash."
        primaryButtonText="Uninstall" secondaryButtonText="Cancel" primaryButtonVariant="danger"
        isPrimaryLoading={isUninstalling} returnFocusRef={triggerRef}
        onPrimary={() => void uninstallApp()} onSecondary={() => setUninstallTarget(null)} />}
    </>
  );
}
