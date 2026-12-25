import type { ReactNode, Ref } from "react";
import { PreviewToolbar } from "@/components/layout/preview-toolbar";
import { Button, Input } from "@/components/ui";
import { AppWindow, ChevronLeft, Close, Option, Reload, RequestEdits } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { BLANK_URL } from "../../../../shared/browser-url";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { browserAddressParts } from "../lib/browser-address";
import type { BrowserTabViewModel } from "./browser-tab-strip";
import type { BrowserHeader } from "./preview-surface";

export type BrowserToolbarCommand = "back" | "forward" | "stop" | "reload" | "address" | "annotate" | "menu" | "appSetup";

function BrowserSiteInfo({ tab }: { tab: BrowserTabViewModel }) {
  const { host, path } = browserAddressParts(tab.url);
  const title = tab.title.trim();
  const showTitle = title && title !== "New tab" && title !== tab.url && title !== host && title !== host + path;

  return (
    <span
      aria-hidden
      dir="ltr"
      className="pointer-events-none absolute inset-x-1 flex text-primary-600 group-focus-within/address:hidden @sm/browser:inset-x-2 dark:text-primary-400"
    >
      <span className="truncate">{tab.isHtmlPreview ? title || host : host}</span>
      {!tab.isHtmlPreview && (
        <span className="@container/detail min-w-0 flex-1 text-primary-500 dark:text-primary-500/80">
          {showTitle && (
            <span className="hidden truncate pl-1 group-hover/address:hidden @min-[3rem]/detail:block">
              / <bdi>{title}</bdi>
            </span>
          )}
          <span className="hidden truncate group-hover/address:block">{path}</span>
        </span>
      )}
    </span>
  );
}

interface BrowserToolbarProps {
  tab: BrowserTabViewModel | null;
  splitPane?: BrowserHeader;
  onCommand(command: BrowserToolbarCommand): void;
  children?: ReactNode;
  selectMode?: boolean;
  browserMenuOpen?: boolean;
  browserMenuButtonRef?: Ref<HTMLButtonElement>;
  appSetupBusy?: boolean;
  appSetupButtonRef?: Ref<HTMLButtonElement>;
}

export function BrowserToolbar({
  tab, splitPane, onCommand, children, selectMode = false, browserMenuOpen = false,
  browserMenuButtonRef, appSetupBusy, appSetupButtonRef,
}: BrowserToolbarProps) {
  const backShortcut = useKeyboardShortcutBinding("browser.back");
  const forwardShortcut = useKeyboardShortcutBinding("browser.forward");
  const isBlank = !tab?.url || tab.url === BLANK_URL;
  const appSetupLabel = tab?.isHtmlAppUpdate ? "Update app" : "Install as app";
  return (
    <div className="relative @container/browser">
      <PreviewToolbar aria-label="Browser navigation" className={cn(splitPane && "h-(--shell-header-height) gap-0.5", splitPane?.grip ? "pl-0" : undefined)}>
        {splitPane?.grip}
        <div className="flex shrink-0 items-center @sm/browser:gap-2">
          <Button
            variant="icon"
            tooltip="Back"
            tooltipShortcut={keyboardShortcutLabel(backShortcut)}
            tooltipPosition="top"
            onClick={() => onCommand("back")}
            disabled={!tab?.canGoBack}
            aria-label="Back"
          >
            <ChevronLeft className="scale-125 [&>path]:stroke-[1.4]" />
          </Button>
          <Button
            variant="icon"
            tooltip="Forward"
            tooltipShortcut={keyboardShortcutLabel(forwardShortcut)}
            tooltipPosition="top"
            onClick={() => onCommand("forward")}
            disabled={!tab?.canGoForward}
            aria-label="Forward"
          >
            <ChevronLeft className="scale-125 rotate-180 [&>path]:stroke-[1.4]" />
          </Button>
          <Button
            variant="icon"
            tooltip={tab?.isLoading ? "Stop" : "Reload"}
            tooltipPosition="top"
            onClick={() => onCommand(tab?.isLoading ? "stop" : "reload")}
            className="group"
            aria-label={tab?.isLoading ? "Stop" : "Reload"}
          >
            {tab?.isLoading ? (
              <Close className="size-4 transition-transform duration-200 group-active:rotate-90" />
            ) : (
              <Reload className="size-4 transition-transform duration-200 group-active:rotate-90 motion-reduce:transition-none" />
            )}
          </Button>
        </div>

        {splitPane?.icon && <span data-browser-tab-icon="" className="mx-1 flex shrink-0 items-center">{splitPane.icon}</span>}
        <div className={cn(
          "group/address relative flex min-w-0 flex-1 items-center rounded-md text-xs font-medium @sm/browser:mx-1 @sm/browser:text-s",
          "transition-colors hover:bg-primary-950/5 focus-within:bg-primary-950/5 dark:hover:bg-primary/6 dark:focus-within:bg-primary/6",
        )}>
          {tab && !isBlank && <BrowserSiteInfo tab={tab} />}
          {children ?? (
            <Input
              variant="bare"
              role="combobox"
              aria-label="Search or enter address"
              aria-expanded={false}
              placeholder="Search or enter address"
              value={isBlank ? "" : tab?.url}
              readOnly
              onFocus={() => onCommand("address")}
              onClick={() => onCommand("address")}
              className={cn("h-7.5 w-full bg-transparent pl-1 @sm/browser:pl-2", !isBlank && "opacity-0")}
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {tab?.isHtmlPreview && (
            <Button
              key={tab.tabId}
              ref={appSetupButtonRef}
              variant="ghost"
              title={appSetupLabel}
              disabled={tab.isLoading || tab.isCrashed || appSetupBusy}
              onClick={() => onCommand("appSetup")}
              className="min-h-7 gap-1.5 whitespace-nowrap px-2 text-xs"
            >
              <AppWindow aria-hidden className="size-4 shrink-0" />
              <span className="@max-md/browser:sr-only">{appSetupLabel}</span>
            </Button>
          )}
          <Button
            variant="icon"
            tooltip={selectMode ? "Exit annotation mode" : "Annotate browser"}
            tooltipShortcut="Esc"
            tooltipPosition="top-left"
            onClick={() => onCommand("annotate")}
            className={selectMode ? "text-accent dark:text-accent" : undefined}
            aria-label={selectMode ? "Exit annotation mode" : "Annotate browser"}
            aria-pressed={selectMode}
          >
            <RequestEdits className="size-4" />
          </Button>
          <Button
            variant="icon"
            ref={browserMenuButtonRef}
            tooltip="Browser menu"
            tooltipPosition="top-left"
            onClick={() => onCommand("menu")}
            onMouseDown={(event) => event.stopPropagation()}
            aria-label="Open browser menu"
            aria-haspopup="menu"
            aria-expanded={browserMenuOpen}
          >
            <Option className="size-4 rotate-90" />
          </Button>
        </div>
        {splitPane?.actions}
      </PreviewToolbar>
    </div>
  );
}
