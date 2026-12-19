import { createContext, useContext, useState, type ReactNode } from "react";
import { PaneChromeContext, PreviewLayoutContext } from "@/components/layout/split/context";
import { PreviewPanelControls } from "@/components/layout/preview-panel-controls";
import { ShellHeader } from "@/components/layout/shell-header";
import { Text } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { PreviewTab } from "@/lib/redux/slices/previewSlice";
import { PreviewTabIcon } from "./preview-tab-icon";

export const PreviewControlsContext = createContext<{
  tabs: PreviewTab[];
  appActionsHost: HTMLDivElement | null;
  tabActions(tab: PreviewTab): ReactNode;
  close(tab: PreviewTab): void;
} | null>(null);

export type BrowserHeader = { position: number; grip: ReactNode; actions: ReactNode; icon: ReactNode };
interface Props {
  id: string;
  selected: boolean;
  browser?: boolean;
  children(visible: boolean, header?: BrowserHeader, appActionsHost?: HTMLDivElement | null): ReactNode;
}

// Keep the same content subtree in desktop, minimized and single-panel modes.
// In particular, moving a document must not recreate its PDF renderer.
export function PreviewSurface(props: Props) {
  const split = useContext(PreviewLayoutContext);
  const body = <SurfaceContent {...props} visible={split?.active ? split.visible.includes(props.id) : props.selected} />;
  return split ? split.wrap(props.id, body, props.browser) : body;
}

function SurfaceContent({ id, browser, visible, children }: Props & { visible: boolean }) {
  const pane = useContext(PaneChromeContext);
  const controls = useContext(PreviewControlsContext);
  const [paneActionsHost, setPaneActionsHost] = useState<HTMLDivElement | null>(null);
  const tab = controls?.tabs.find(item => item.id === id);
  const actions = pane && tab && <>
    {tab.kind === "app" && <div ref={setPaneActionsHost} className="contents" />}
    {controls?.tabActions(tab)}
    {pane.minimize}
    <PreviewPanelControls label="preview tab" isExpanded={false} onClose={() => controls?.close(tab)} />
  </>;
  const title = tab?.kind === "document" ? tab.doc.fileName : tab?.title || "New tab";
  const icon = tab && <PreviewTabIcon tab={tab} split />;
  const browserHeader = pane && browser && window.api?.browser ? { ...pane, actions, icon } : undefined;
  return <div className={pane ? "relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-primary dark:bg-primary-950" : "contents"}
    data-preview-panel={pane ? "" : undefined} role={pane ? "tabpanel" : undefined}
    aria-labelledby={pane ? "preview-tab-" + id : undefined}>
    {pane && tab && !browserHeader && <ShellHeader className="border-b border-primary-200/60 dark:border-primary-800/50" actions={actions}>
      {pane.grip}
      <Text as="span" size="s" weight="medium" title={title}
        className={cn("flex min-w-0 items-center gap-1.5 self-center", tab.kind === "document" && !pane.grip ? "ml-3" : "ml-1")}>
        {icon}
        <span className="truncate">{title}</span>
      </Text>
    </ShellHeader>}
    <div className={pane ? "relative min-h-0 flex-1 overflow-hidden" : "contents"}>
      {children(visible, browserHeader, pane ? paneActionsHost : controls?.appActionsHost)}
    </div>
  </div>;
}
