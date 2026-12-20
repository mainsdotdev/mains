import { useLayoutEffect, useState, type ReactNode } from "react";
import { nativeDropdownText, type NativeDropdownItem } from "../../../shared/native-dropdown";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { useCapabilities } from "@/lib/platform";
import { onTransportChange } from "@/lib/transport/registry";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSub, type DropdownMenuProps } from "./dropdown-menu";

type Action = {
  label: string;
  icon?: ReactNode;
  symbol?: string;
  labelClassName?: string;
  sublabel?: string;
  nativeIcon?: () => Promise<string | undefined>;
} & (
  | { submenu: DropdownAction[] }
  | ({ selected?: boolean; multiple?: boolean; danger?: boolean } & (
      | { onSelect(): void; disabled?: boolean }
      | { disabled: true; onSelect?: never }
    ))
);

export type DropdownAction = { separator: true } | Action;

interface Props extends Omit<DropdownMenuProps, "isOpen" | "aria-label" | "aria-labelledby"> {
  label: string;
  items: DropdownAction[];
  aboveBrowser?: boolean;
  native?: boolean;
  /** Wait for the first result before freezing the native list. HTML can update in place. */
  loading?: boolean;
}

function nativeChoices(items: DropdownAction[]) {
  const actions: Array<(() => void) | undefined> = [];
  const images: Array<() => Promise<void>> = [];
  const project = (item: DropdownAction): NativeDropdownItem => {
    if ("separator" in item) return { separator: true };
    const { label, symbol, sublabel, nativeIcon } = item;
    const row: NativeDropdownItem = "submenu" in item
      ? { label, symbol, sublabel, submenu: item.submenu.map(project) }
      : { label, symbol, sublabel, selected: item.selected, disabled: item.disabled,
          choice: actions.push(item.disabled ? undefined : item.onSelect) - 1 };
    if (nativeIcon) images.push(async () => { row.iconPng = await nativeIcon(); });
    return row;
  };
  return { rows: items.map(project), actions, images };
}

function estimateNativeMenuWidth(items: NativeDropdownItem[]) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return undefined;
  context.font = "13px system-ui";
  let textWidth = 0;
  let hasImage = false;
  let hasSubmenu = false;
  for (const row of items) {
    if ("separator" in row) continue;
    textWidth = Math.max(textWidth, context.measureText(nativeDropdownText(row.label)).width);
    if (row.sublabel) textWidth = Math.max(textWidth, context.measureText(nativeDropdownText(row.sublabel)).width);
    hasImage ||= !!(row.symbol || row.iconPng);
    hasSubmenu ||= "submenu" in row;
  }
  // Electron exposes the popup point but not AppKit's measured width. Budget
  // for the menu's outer insets, image column and submenu arrows in native points.
  const imageWidth = hasImage ? 22 : 0;
  const submenuWidth = hasSubmenu ? 30 : 0;
  return Math.ceil(textWidth) + 36 + imageWidth + submenuWidth;
}

function renderItems(items: DropdownAction[], close: () => void) {
  return items.map((item, index): ReactNode => {
    if ("separator" in item) return <div key={index} role="separator" aria-orientation="horizontal"
      className="mx-1.5 my-1 h-px bg-primary-200/70 dark:bg-primary-700/40" />;
    const label = <>{item.icon}<span className={item.labelClassName ?? "truncate"}>{item.label}</span></>;
    if ("submenu" in item) return <DropdownMenuSub key={index} label={label}>
      {renderItems(item.submenu, close)}
    </DropdownMenuSub>;
    if (!item.onSelect && !item.icon) return <div key={index} className="truncate px-2 py-1.5 text-xs text-primary-500"
      title={item.label}>{item.label}</div>;
    return <DropdownMenuItem key={index} selected={item.selected} disabled={item.disabled}
      selection={item.multiple ? "multiple" : "single"} variant={item.danger ? "danger" : "default"}
      onClick={() => { if (!item.multiple) close(); item.onSelect?.(); }}>{label}</DropdownMenuItem>;
  });
}

/** Mount for one open menu. AppKit and the HTML fallback share the same actions. */
export function ActionDropdown({ loading, native = true, ...props }: Props) {
  const { macWindowChrome } = useCapabilities();
  const show = native && macWindowChrome ? window.api?.app?.showDropdown : undefined;
  const waiting = !!show && loading;
  const { onClose, triggerRef } = props;
  useLayoutEffect(() => {
    if (!waiting) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && triggerRef?.current?.contains(event.target)) return;
      onClose();
    };
    const unsubscribe = onTransportChange(onClose);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", onClose);
    return () => {
      unsubscribe();
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", onClose);
    };
  }, [waiting, onClose, triggerRef]);
  return waiting ? null : <MenuSession {...props} show={show} />;
}

function MenuSession({ label, items, position, onClose, aboveBrowser, children, show, ...props }: Props & {
  show?: typeof window.api.app.showDropdown;
}) {
  // Keep the displayed choices bound to their original actions, even if a
  // background update renames a tab or reorders the collection list.
  const [session] = useState(() => show ? { show, position, openUpward: props.openUpward, onClose, ...nativeChoices(items) } : null);
  const [fallback, setFallback] = useState(!session);
  useSuppressBrowserView(!!aboveBrowser && fallback);

  useLayoutEffect(() => {
    if (!session) return;
    const { show, position, rows, actions, onClose: close } = session;
    const { x, y } = "sideAnchor" in position
      ? { x: position.sideAnchor.right + 4, y: position.sideAnchor.top }
      : position;
    const alignRight = !("sideAnchor" in position) && position.alignRight;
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
        const rightAlignedWidth = alignRight ? estimateNativeMenuWidth(rows) : undefined;
        result = await show({ id, x, y, items: rows, openUpward: session.openUpward,
          ...(rightAlignedWidth !== undefined && { rightAlignedWidth }) });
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
    {children ?? renderItems(items, onClose)}
  </DropdownMenu> : null;
}
