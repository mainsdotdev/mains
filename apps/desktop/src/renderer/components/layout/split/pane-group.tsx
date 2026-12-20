import { useRef, useState, type ReactNode } from "react";
import { ActionDropdown, Button } from "@/components/ui";
import { AssistantSteps, Bash, Chat, FileIconComponent, Page, Playbooks, Review, Web } from "@/components/ui/icons";
import { Globe } from "@/components/ui/icons/space";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { AtlasPageIcon } from "@/features/atlas/components/atlas-page-icon";
import { PreviewTabIcon } from "@/features/workspace/components/preview-tab-icon";
import { cn } from "@/lib/cn";
import { NEUTRAL_ICON_CLASS } from "@/lib/icon-registry";
import { cloneNativeControl, nativeControlPng } from "@/lib/native-control-image";
import { assistantsApi } from "@/lib/redux/api/assistantsApi";
import { atlasApi } from "@/lib/redux/api/atlasApi";
import type { PreviewTab } from "@/lib/redux/slices/previewSlice";
import type { Entry } from "./layout";
import type { SplitController } from "./use-split-layout";

const symbols = { chat: "bubble.left", terminal: "terminal", atlas: "globe", main: "bubble.left", page: "doc.text", playbook: "play.rectangle", mate: "person.crop.circle", preview: "globe", review: "doc.text.magnifyingglass" };
const icons = { chat: Chat, terminal: Bash, atlas: Globe, main: Chat, page: Page, playbook: Playbooks, mate: AssistantSteps, preview: Web, review: Review };

interface GroupItem {
  pane: Entry;
  title: string;
  tab?: PreviewTab;
  icon: keyof typeof icons;
}

function MateIcon({ id, accountId, className }: { id: string; accountId: string; className: string }) {
  const { assistant } = assistantsApi.endpoints.assistantOverview.useQueryState(accountId, {
    selectFromResult: ({ currentData }) => ({ assistant: currentData?.assistants.find(item => item.id === id) }),
  });
  return assistant ? <AssistantAvatar avatar={assistant.avatar} seed={id} animated={false} className={className} />
    : <AssistantSteps aria-hidden className={className} />;
}

function PageIcon({ id, accountId, className }: { id: string; accountId: string; className: string }) {
  const { icon } = atlasApi.endpoints.atlasPage.useQueryState({ accountId, id }, {
    selectFromResult: ({ currentData }) => ({ icon: currentData?.item.metadata?.icon }),
  });
  return <AtlasPageIcon icon={icon} className={cn(NEUTRAL_ICON_CLASS, className)} />;
}

function ItemIcon({ item: { pane, icon, tab }, controller, mainPaneIcon, className }: {
  item: GroupItem;
  controller: SplitController;
  mainPaneIcon?: ReactNode;
  className?: string;
}) {
  const size = cn("size-4 shrink-0", className);
  if (tab) return <PreviewTabIcon tab={tab} split className={size} />;
  if (pane.kind === "editor") return <FileIconComponent aria-hidden fileName={pane.title.replace(/\.diff$/i, "")} className={size} />;
  if (pane.kind === "main" && mainPaneIcon) return mainPaneIcon;
  const mateId = pane.kind === "mate" ? pane.id : pane.kind === "main" ? controller.mainMateId : null;
  if (mateId) return <MateIcon id={mateId} accountId={controller.accountId} className={size} />;
  const pageId = pane.kind === "page" ? pane.id : pane.kind === "main" ? controller.mainPageId : undefined;
  if (pageId) return <PageIcon id={pageId} accountId={controller.accountId} className={cn("text-[length:inherit]", size)} />;
  const Icon = icons[icon];
  return <Icon aria-hidden className={size} />;
}

interface Props {
  controller: SplitController;
  mainTitle: string;
  mainPaneIcon?: ReactNode;
  visible: Entry[];
  onSelect(key: string, previewId?: string): void;
}

function groupItem(pane: Entry, mainTitle: string, { preview, mainIcon }: SplitController): GroupItem {
  const tab = pane.kind === "preview" ? preview.group.tabs.find(tab => tab.id === pane.id) : undefined;
  if (tab?.kind === "document") return { pane, tab, icon: "page", title: tab.doc.fileName };
  if (pane.kind === "main") return { pane, icon: mainIcon, title: mainTitle };
  if (pane.kind === "preview") return { pane, tab, icon: "preview", title: tab ? tab.title || "New tab" : "Preview" };
  if (pane.kind === "editor") return { pane, icon: "page", title: pane.title };
  return { pane, icon: pane.kind, title: pane.title };
}

interface MinimizedProps extends Omit<Props, "visible"> {
  snapshots: { key: string; image: HTMLImageElement }[];
  animating?: string;
}

export function MinimizedPanes({ controller, mainTitle, mainPaneIcon, snapshots, animating, onSelect }: MinimizedProps) {
  const { layout } = controller;
  const panes = layout.panes.filter(pane => !layout.recent.includes(pane.key) || pane.key === animating);
  if (!panes.length) return null;
  return <>
    <div className="flex min-w-0 items-center gap-4 overflow-x-auto px-2 py-2 [-webkit-app-region:no-drag] [scrollbar-width:none]">
      {panes.map(pane => {
        const item = groupItem(pane, mainTitle, controller);
        const image = snapshots.find(shot => shot.key === pane.key)?.image;
        return <Button key={pane.key} variant="bare" title={item.title} aria-label={`Restore ${item.title}`}
          data-minimized-pane={pane.key} onClick={() => onSelect(pane.key, item.tab?.id)}
          className={cn("relative h-7 w-16 shrink-0 rounded-md bg-primary-100 shadow-sm transition-transform motion-safe:hover:scale-105 dark:bg-primary-800",
            animating === pane.key && "invisible")}>
          {image ? <img src={image.src} alt="" draggable={false} className="size-full rounded-[inherit] object-cover object-top" />
            : <span className="block truncate px-2 text-xs text-primary-600 dark:text-primary-300">{item.title}</span>}
          <span aria-hidden className="absolute inset-0 rounded-[inherit] bg-primary-950/5 ring-1 ring-primary-950/15 ring-inset dark:bg-primary/[0.07] dark:ring-primary/20" />
          <span aria-hidden className="absolute -top-1 -left-1.5 grid size-[15px] place-items-center rounded-[4px] bg-primary text-xs text-primary-700 shadow-sm ring-1 ring-primary-300/50 dark:bg-primary-700 dark:text-primary-100 dark:ring-primary/15 [&_svg]:size-3">
            <ItemIcon item={item} controller={controller} mainPaneIcon={mainPaneIcon} className="size-3" />
          </span>
        </Button>;
      })}
    </div>
    <span aria-hidden className="mx-1.5 h-[18px] w-px shrink-0 bg-primary-950/15 dark:bg-primary/15" />
  </>;
}

// Copy the mark alone, without the fan's tilted card, border or shadow.
async function paneIconPng(card?: HTMLElement) {
  const icon = card?.firstElementChild;
  if (!icon) return;
  const image = icon instanceof HTMLImageElement ? icon : icon.querySelector("img");
  // A parked tab may have just mounted. Give cached icons a chance to
  // decode without waiting for a network response to open the menu.
  if (image && !image.complete) {
    await Promise.race([image.decode(), new Promise(resolve => setTimeout(resolve, 50))]);
  }
  if (image && !image.naturalWidth) return;
  const copy = cloneNativeControl(icon);
  const frame = document.createElement("div");
  frame.style.cssText = "display:flex;align-items:center;justify-content:center;width:16px;height:16px";
  // A chat can have several overlapping provider marks.
  const size = Math.max(parseFloat(copy.style.width), parseFloat(copy.style.height));
  if (size > 0) copy.style.scale = String(16 / size);
  frame.append(copy);
  return nativeControlPng(frame, 16, 16);
}

export function PaneGroup({ controller, mainTitle, mainPaneIcon, visible, onSelect }: Props) {
  const { layout, preview } = controller;
  const trigger = useRef<HTMLButtonElement>(null);
  const cards = useRef(new Map<string, HTMLSpanElement>());
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const items = layout.panes.map(pane => groupItem(pane, mainTitle, controller));
  const shown = ({ pane }: GroupItem) => visible.includes(pane);
  const stack = items.filter(shown);
  const extra = items.length - stack.length;
  function card(item: GroupItem, index?: number) {
    const { key } = item.pane;
    return <span key={key} ref={node => {
      if (node) cards.current.set(key, node);
      else cards.current.delete(key);
    }} className={cn("grid size-[18px] place-items-center text-sm text-primary-700 dark:text-primary-100 [&_svg]:size-3.5",
      index === undefined ? "invisible absolute" : "pane-card rounded-md bg-primary shadow-sm ring-1 ring-primary-300/50 dark:bg-primary-700 dark:ring-primary-950/60")}
      style={index === undefined ? undefined : { zIndex: stack.length - index, rotate: `${(index - (stack.length - 1) / 2) * 9}deg` }}>
      <ItemIcon item={item} controller={controller} mainPaneIcon={mainPaneIcon} className="size-3.5" />
    </span>;
  }

  return <>
    <Button ref={trigger} variant="bare" aria-label={`Open panes, ${mainTitle} (${items.length})`}
      aria-haspopup="menu" aria-expanded={!!position} title={mainTitle}
      className="pane-group ml-2 inline-flex h-[30px] min-w-0 max-w-80 items-center gap-3 rounded-full border border-primary-300/80 bg-primary/50 pr-2.5 pl-3 text-s font-medium text-primary-950 shadow-xs transition-colors [-webkit-app-region:no-drag] hover:bg-primary-200/60 dark:border-primary-700/80 dark:bg-primary/5 dark:text-primary dark:hover:bg-primary/10"
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setPosition(position ? undefined : { x: rect.left, y: rect.bottom + 6 });
      }}>
      <span className="truncate">{mainTitle}</span>
      <span aria-hidden className="pane-stack flex shrink-0 items-center">
        {stack.map(card)}
        {/* Parked and minimized panes also need an icon when opening the menu. */}
        {position && items.filter(item => !shown(item)).map(item => card(item))}
        {extra > 0 && <span className="pl-1.5 text-xs text-primary-500">+{extra}</span>}
      </span>
    </Button>
    {/* Tab panels keep accessible names even when the menu is closed. */}
    {items.map(({ pane, tab, title }) => {
      if (!tab || !visible.includes(pane)) return null;
      const id = `preview-tab-${tab.id}`;
      return <span key={id} id={id} hidden>{title}</span>;
    })}
    {position && <ActionDropdown label="Open panes" position={position} triggerRef={trigger}
      origin="top-left" initialFocus="selected" scrollable minWidth={224} aboveBrowser={preview.isOpen}
      onClose={() => setPosition(undefined)}
      items={items.map(item => ({
        label: item.title,
        icon: <ItemIcon item={item} controller={controller} mainPaneIcon={mainPaneIcon} />,
        symbol: symbols[item.icon],
        nativeIcon: () => paneIconPng(cards.current.get(item.pane.key)),
        selected: shown(item) && layout.recent.at(-1) === item.pane.key,
        labelClassName: cn("max-w-64 truncate", !shown(item) && "text-primary-500"),
        onSelect: () => onSelect(item.pane.key, item.tab?.id),
      }))}
    />}
  </>;
}
