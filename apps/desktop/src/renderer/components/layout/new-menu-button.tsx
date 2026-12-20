import { useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { Button, DropdownMenu, DropdownMenuItem, Input, moveMenuFocus, toast } from "@/components/ui";
import { ChevronLeft, Plus } from "@/components/ui/icons";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { useCapabilities } from "@/lib/platform";
import { getTransport } from "@/lib/transport";
import type { NewMenuKind, NewMenuRequest } from "../../../shared/new-menu";
import type { WorkspaceChatPane } from "./split/layout";
import { useNewMenuActions } from "./use-new-menu-actions";
import { menuIcons, newMenuImages } from "./new-menu-images";
import "./new-menu.css";

const MENU_WIDTH = 376;
const opensDirectly = (kind: NewMenuKind) => kind === "browser" || kind === "terminal";
type FallbackMenu = NewMenuRequest & { select(index: number | null): void };

export function NewMenuButton({ browserEnabled, previewOpen, newChat }: { browserEnabled: boolean; previewOpen: boolean; newChat?: Pick<WorkspaceChatPane, "workspaceId" | "spaceId"> }) {
  const { scope, load, ready } = useNewMenuActions(browserEnabled, newChat);
  const { macWindowChrome } = useCapabilities();
  const trigger = useRef<HTMLButtonElement>(null);
  const session = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [fallback, setFallback] = useState<FallbackMenu>();
  // Only HTML menus need to hide the native browser.
  useSuppressBrowserView(!!fallback && previewOpen);
  useLayoutEffect(() => () => {
    session.current?.abort();
    session.current = null;
  }, [scope]);

  async function select(request: NewMenuRequest, right: number, signal: AbortSignal) {
    const present = macWindowChrome && window.api?.app?.showNewMenu;
    if (present) {
      const cancel = () => { void present(null).catch(() => {}); };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await present(request);
        if (result.success) return result.data;
        console.warn("Native New menu unavailable", result.error);
      } catch (error) {
        console.warn("Native New menu unavailable", error);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    }
    if (signal.aborted) return null;
    return new Promise<number | null>(resolve => {
      signal.addEventListener("abort", () => resolve(null), { once: true });
      setFallback({ ...request, x: right - MENU_WIDTH, select: resolve });
    });
  }

  async function show() {
    if (session.current) {
      session.current.abort();
      return;
    }
    const owner = getTransport();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && getTransport() === owner;
    session.current = controller;
    setOpen(true);
    try {
      const catalog = await load(current);
      if (!current()) return;
      const images = await newMenuImages(catalog);
      const button = trigger.current;
      if (!current() || !button) return;
      const rect = button.getBoundingClientRect();
      const index = await select({
        x: rect.left + rect.width / 2, y: rect.bottom + 3, ...images, recents: catalog.recents, currentWorkspace: catalog.currentWorkspace,
      }, rect.right, controller.signal);
      if (session.current === controller) setFallback(undefined);
      if (current() && index !== null) await catalog.actions[index]?.run();
    } catch (error) {
      if (current()) toast.error(errorText(error));
    } finally {
      if (!session.current || session.current === controller) {
        session.current = null;
        setOpen(false);
        setFallback(undefined);
      }
    }
  }

  return <>
    <Button ref={trigger} disabled={!ready} aria-haspopup={macWindowChrome && !fallback ? "dialog" : "menu"}
      aria-expanded={open} onClick={() => { void show(); }}
      className="new-menu-trigger inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-transparent bg-primary-900 px-2.5 text-s font-semibold text-primary disabled:opacity-100 dark:border-primary/60 dark:bg-primary-200 dark:text-primary-950">
      <span aria-hidden="true" className="new-menu-trigger-icons grid size-4 shrink-0">
        <Plus className="size-4" />
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className="size-4">
          <path fill="currentColor" stroke="none" d="M2 9C2.12 6.53 2.4 5.19 3.17157 4.31802C4.34315 3 6.22876 3 10 3H14C17.7712 3 19.6569 3 20.8284 4.31802C22 5.63604 22 7.75736 22 12C22 16.2426 22 18.364 20.8284 19.682C19.89 20.74 18.5 20.95 16 21V15C16 12.1716 16 10.7574 15.1213 9.87868C14.2426 9 12.8284 9 10 9Z" />
          <path d="M2 12C2 7.75736 2 5.63604 3.17157 4.31802C4.34315 3 6.22876 3 10 3H14C17.7712 3 19.6569 3 20.8284 4.31802C22 5.63604 22 7.75736 22 12C22 16.2426 22 18.364 20.8284 19.682C19.6569 21 17.7712 21 14 21H10C6.22876 21 4.34315 21 3.17157 19.682C2 18.364 2 16.2426 2 12Z" />
          <path d="M2 9H10C12.8284 9 14.2426 9 15.1213 9.87868C16 10.7574 16 12.1716 16 15V21" />
          <path d="M10 21L10 9" />
        </svg>
      </span>
      New
    </Button>
    {fallback && <NewDropdown menu={fallback} trigger={trigger} />}
  </>;
}

const labels = { chat: "Chat", mate: "Mates", playbook: "Playbook", page: "Atlas page", browser: "Browser", terminal: "Terminal", workspace: "Workspace" };
const headings = { chat: "Chats", mate: "Mates", playbook: "Playbooks", page: "Atlas pages", browser: "Browser", terminal: "Terminal", workspace: "Workspaces" };

function NewDropdown({ menu, trigger }: { menu: FallbackMenu; trigger: React.RefObject<HTMLButtonElement | null> }) {
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [category, setCategory] = useState<NewMenuKind>();
  const [workspaceIndex, setWorkspaceIndex] = useState<number>();
  const [query, setQuery] = useState("");
  const reducedMotion = useReducedMotion();
  const term = query.trim().toLocaleLowerCase();
  const { items, recents, select } = menu;
  const hasMates = items.some(item => item.kind === "mate");
  const hasPages = items.some(item => item.kind === "page");
  const fullMenu = hasMates && hasPages;
  const shortcuts: NewMenuKind[] = fullMenu ? ["mate", "playbook", "page", "browser"]
    : hasMates ? ["mate", "browser"] : hasPages ? ["page", "browser"] : ["playbook", "browser"];
  const hasChat = items.some(item => item.kind === "workspace");
  if (hasChat) shortcuts.unshift("chat");
  const hasTerminal = items.some(item => item.kind === "terminal");
  if (hasTerminal) shortcuts.push("terminal");
  const wrapsShortcuts = shortcuts.length > 4;
  const indices = !category && !term ? recents : items.flatMap((item, index) => {
    if (category ? item.kind !== category : item.kind === "workspace") return [];
    if (item.kind === "chat" && (category === "chat"
      ? item.workspaceIndex !== workspaceIndex
      : item.create || item.workspaceIndex !== menu.currentWorkspace)) return [];
    return item.title.toLocaleLowerCase().includes(term) || item.branch?.toLocaleLowerCase().includes(term) ? [index] : [];
  });
  const heading = category === "workspace" ? "New chat in"
    : category === "chat" && workspaceIndex !== undefined ? `Chats in ${items[workspaceIndex].title}`
    : term ? indices.length ? "Search results" : "No matches" : category ? headings[category] : "Recents";
  function create(kind: NewMenuKind) {
    const index = items.findIndex(item => item.kind === kind && item.create);
    if (index >= 0) select(index);
  }
  function choose(kind?: NewMenuKind, index?: number) {
    setCategory(kind);
    setWorkspaceIndex(index);
    setQuery("");
    search.current?.focus();
  }
  return <DropdownMenu isOpen aria-label="New" position={menu} initialFocusRef={search}
    onClose={() => select(null)} triggerRef={trigger} origin="top-right" scrollable minWidth={MENU_WIDTH}
    maxHeight={wrapsShortcuts ? 430 : 366}>
    <div className="p-1">
      <Input variant="bare" ref={search} aria-label="Search" type="text" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={category ? "Search " + headings[category].toLowerCase()
          : hasChat ? "Search chats and other items"
          : hasTerminal ? "Search mates, playbooks, pages, sites and terminals"
          : fullMenu ? "Search mates, playbooks, pages and sites"
          : hasMates ? "Search mates and sites"
          : hasPages ? "Search Atlas pages and sites" : "Search playbooks and sites"}
        className="h-9 w-full rounded-full bg-primary-950/5 px-3.5 text-left text-s outline-none dark:bg-primary/10"
        onKeyDown={event => {
          if (event.key === "Enter" && indices.length) select(indices[0]);
          if ((category === "workspace" || category === "chat") && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            moveMenuFocus(event, results.current);
          }
          if (event.key === "Escape" && (category || query)) {
            event.stopPropagation();
            choose(category === "chat" ? "workspace" : undefined);
          }
        }} />
      <div className={`mt-2 grid gap-1 ${wrapsShortcuts ? "grid-cols-4" : "grid-flow-col auto-cols-[calc(25%-3px)] justify-center"}`}>
        {shortcuts.map(kind => {
          const Icon = menuIcons[kind];
          const target = kind === "chat" ? "workspace" : kind;
          const selected = category === target || (kind === "chat" && category === "chat");
          return <DropdownMenuItem key={kind} indicator="none" disabled={!items.some(item => item.kind === target)}
            selected={opensDirectly(kind) ? undefined : selected}
            className="new-shortcut flex-col gap-1.5 px-0 py-2 text-xs font-medium disabled:opacity-40"
            onClick={() => opensDirectly(kind) ? create(kind) : choose(category === target ? undefined : target)}>
            <span aria-hidden className="new-shortcut-icon" data-kind={kind}>
              <Icon className="size-7" />
              {(kind === "mate" || kind === "browser") && <Icon className="hidden size-7" />}
            </span>
            {kind === "chat" ? "New chat" : labels[kind]}
          </DropdownMenuItem>;
        })}
      </div>
    </div>
    <div className="relative min-h-[196px] overflow-hidden border-t border-primary-500/25">
      <AnimatePresence initial={false} custom={category ? 1 : -1}>
        <NewResults key={category ?? "recents"} menu={menu} category={category} indices={indices}
          term={term} heading={heading} results={results} back={() => choose(category === "chat" ? "workspace" : undefined)}
          showChats={index => choose("chat", index)} duration={reducedMotion ? 0 : 0.18} />
      </AnimatePresence>
    </div>
  </DropdownMenu>;
}

function NewResults({ menu, category, term, heading, indices, results, back, showChats, duration }: {
  menu: FallbackMenu;
  category?: NewMenuKind;
  term: string;
  heading: string;
  indices: number[];
  results: React.RefObject<HTMLDivElement | null>;
  back: () => void;
  showChats: (index: number) => void;
  duration: number;
}) {
  const present = useIsPresent();
  const { items, select } = menu;
  return <motion.div aria-hidden={!present} inert={!present} className={present ? "" : "absolute inset-x-0 top-0"}
    initial={{ x: category ? "100%" : "-100%" }} animate={{ x: "0%" }}
    exit="leave" variants={{ leave: (direction: number) => ({ x: direction > 0 ? "-100%" : "100%" }) }}
    transition={{ duration, ease: [0.22, 0.72, 0.25, 1] }}>
    <div className="flex h-9 items-center gap-1 px-2 text-xs font-semibold text-primary-500">
      {category && <Button aria-label="Back" variant="icon" onClick={back}><ChevronLeft className="size-4" /></Button>}
      <span className="truncate">{heading}</span>
    </div>
    {!indices.length && (category === "workspace" || category === "chat" || !term) &&
      <p className="px-4 py-3 text-s text-primary-500">{category === "workspace" ? "No matching workspaces"
        : category === "chat" ? "No matching chats" : "No recent items"}</p>}
    <div ref={present ? results : undefined}
      onKeyDown={category === "workspace" || category === "chat" ? event => { moveMenuFocus(event, results.current); } : undefined}>
      {indices.map(index => {
        const item = items[index];
        const Icon = item.create ? Plus : menuIcons[item.kind];
        const row = <DropdownMenuItem indicator="none" disabled={!present}
          onClick={() => select(index)} className={`h-10 gap-1 disabled:opacity-100 ${item.kind === "workspace" ? "pr-16" : ""}`}>
          <span className="grid size-7 shrink-0 place-items-center">
            {item.icon ? <img alt="" className="size-5" src={"data:image/png;base64," + item.icon} />
              : item.avatar ? <img alt="" className="size-6" src={"data:image/png;base64," + item.avatar} />
              : <Icon aria-hidden className="size-5" />}
          </span>
          {item.kind === "workspace" ? <span className="flex min-w-0 flex-col text-left">
            <span className="truncate">{item.title}</span>{" "}
            {item.branch && <span className="truncate text-xs text-primary-500" title={item.branch}>{item.branch}</span>}
          </span> : <span className="truncate">{item.title}</span>}
          {!item.create && !category && <span className="ml-auto shrink-0 text-xs text-primary-500">
            {item.kind === "mate" ? "Mate" : labels[item.kind]}
          </span>}
        </DropdownMenuItem>;
        return item.kind === "workspace" ? <div key={index} className="new-workspace-row relative">
          {row}
          <Button variant="bare" role="menuitem" tabIndex={-1} disabled={!present}
            aria-label={`Chats in ${item.title}${item.branch ? ` (${item.branch})` : ""}`} onClick={() => showChats(index)}
            className="new-workspace-chats absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs text-primary-600 hover:bg-primary-500/10 dark:text-primary-300">
            Chats
          </Button>
        </div> : <div key={index}>{row}</div>;
      })}
    </div>
  </motion.div>;
}
