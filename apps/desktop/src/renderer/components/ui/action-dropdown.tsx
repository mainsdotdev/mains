import { useLayoutEffect, useState, type ReactNode } from "react";
import type { NativeDropdownItem } from "../../../shared/native-dropdown";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { useCapabilities } from "@/lib/platform";
import { onTransportChange } from "@/lib/transport/registry";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSub, type DropdownMenuProps } from "./dropdown-menu";

type Action = {
  label: string;
  icon?: ReactNode;
  symbol?: string;
  labelClassName?: string;
} & (
  | { submenu: DropdownAction[] }
  | { onSelect(): void; selected?: boolean; danger?: boolean; nativeIcon?: () => Promise<string | undefined> }
);

export type DropdownAction = { separator: true } | Action;

interface Props extends Pick<DropdownMenuProps, "triggerRef" | "origin" | "initialFocus" | "scrollable" | "minWidth" | "className"> {
  label: string;
  position: { x: number; y: number; anchorTop?: number };
  items: DropdownAction[];
  onClose(): void;
  aboveBrowser?: boolean;
}

function nativeChoices(items: DropdownAction[]) {
  const actions: Array<() => void> = [];
  const images: Array<() => Promise<void>> = [];
  const project = (item: DropdownAction): NativeDropdownItem => {
    if ("separator" in item) return { separator: true };
    const { label, symbol } = item;
    if ("submenu" in item) return { label, symbol, submenu: item.submenu.map(project) };
    const row: NativeDropdownItem = { label, symbol, selected: item.selected, choice: actions.push(item.onSelect) - 1 };
    const { nativeIcon } = item;
    if (nativeIcon) images.push(async () => { row.iconPng = await nativeIcon(); });
    return row;
  };
  return { rows: items.map(project), actions, images };
}

function renderItems(items: DropdownAction[], close: () => void) {
  return items.map((item, index): ReactNode => {
    if ("separator" in item) return <div key={index} role="separator" aria-orientation="horizontal"
      className="mx-1.5 my-1 h-px bg-primary-200/70 dark:bg-primary-700/40" />;
    const label = <>{item.icon}<span className={item.labelClassName ?? "truncate"}>{item.label}</span></>;
    if ("submenu" in item) return <DropdownMenuSub key={index} label={label}>
      {renderItems(item.submenu, close)}
    </DropdownMenuSub>;
    return <DropdownMenuItem key={index} selected={item.selected} variant={item.danger ? "danger" : "default"}
      onClick={() => { close(); item.onSelect(); }}>{label}</DropdownMenuItem>;
  });
}

/** Mount for one open menu. AppKit and the HTML fallback share the same actions. */
export function ActionDropdown({ label, items, position, onClose, aboveBrowser, ...props }: Props) {
  const { macWindowChrome } = useCapabilities();
  // Keep the displayed choices bound to their original actions, even if a
  // background update renames a tab or reorders the collection list.
  const [session] = useState(() => {
    const show = macWindowChrome && window.api?.app?.showDropdown;
    return show ? { show, position, onClose, ...nativeChoices(items) } : null;
  });
  const [fallback, setFallback] = useState(!session);
  useSuppressBrowserView(!!aboveBrowser && fallback);

  useLayoutEffect(() => {
    if (!session) return;
    const { show, position: { x, y }, rows, actions, onClose: close } = session;
    const id = crypto.randomUUID();
    let pending = true;
    let presented = false;
    const cancel = () => {
      if (!pending) return;
      pending = false;
      if (presented) void show({ id, dismiss: true }).catch(() => {});
    };
    const unsubscribe = onTransportChange(() => { cancel(); close(); });
    // Let a same-commit unmount (including a StrictMode remount) cancel the
    // request before opening a system menu that would take keyboard focus.
    queueMicrotask(async () => {
      if (!pending) return;
      // A missing image falls back to that row's symbol. The owner can
      // change while Chromium decodes the icons, before AppKit opens.
      if (session.images.length) {
        await Promise.allSettled(session.images.map(load => load()));
        if (!pending) return;
      }
      presented = true;
      let result;
      try {
        result = await show({ id, x, y, items: rows });
      } catch {
        // An older main process may not have registered this channel yet.
      }
      if (!pending) return;
      pending = false;
      if (!result?.success) return setFallback(true);
      close();
      if (result.data !== null) actions[result.data]?.();
    });
    return () => { unsubscribe(); cancel(); };
  }, [session]);

  return fallback ? <DropdownMenu isOpen aria-label={label} position={position} onClose={onClose} {...props}>
    {renderItems(items, onClose)}
  </DropdownMenu> : null;
}
