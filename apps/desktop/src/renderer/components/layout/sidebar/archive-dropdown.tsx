import type { ReactNode, RefObject } from "react";
import { ActionDropdown, Modal, type DropdownAction } from "@/components/ui";

export type ArchivePosition = { x: number; y: number } | "search" | null;

interface Entry {
  label: string;
  symbol: string;
  sublabel?: string;
  onOpen?: () => void;
  onRestore(): void;
  onDelete(): void;
  removeOnly?: boolean;
}

/** AppKit shows recent entries with action submenus. Search uses the full,
 * live list, which also serves as the inline menu on other platforms. */
export function ArchiveDropdown({ label, searchLabel, position, setPosition, triggerRef, searchRef,
  entries, loading, pending, message, children }: {
  label: string;
  searchLabel: string;
  position: ArchivePosition;
  setPosition(position: ArchivePosition): void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  entries: Entry[];
  loading: boolean;
  pending: boolean;
  message: string;
  children: ReactNode;
}) {
  if (!position) return null;
  const close = () => setPosition(null);
  if (position === "search") return (
    <Modal isOpen aria-label={searchLabel} onClose={close} initialFocusRef={searchRef} returnFocusRef={triggerRef}
      className="w-full max-w-md max-h-[min(560px,80vh)] p-3">
      {children}
    </Modal>
  );
  const items: DropdownAction[] = [
    { label: searchLabel + "…", symbol: "magnifyingglass", onSelect: () => setPosition("search") },
    { separator: true },
  ];
  if (!entries.length) items.push({ label: message, disabled: true });
  for (const entry of entries) {
    items.push({
      label: entry.label, symbol: entry.symbol, sublabel: entry.sublabel,
      submenu: [
        ...(entry.onOpen ? [{ label: "Open", symbol: "arrow.up.right.square", onSelect: entry.onOpen }] : []),
        { label: "Restore", symbol: "arrow.uturn.backward", disabled: pending, onSelect: entry.onRestore },
        { label: entry.removeOnly ? "Remove from Trash…" : "Delete permanently…",
          symbol: "trash", disabled: pending, onSelect: entry.onDelete },
      ],
    });
  }
  return (
    <ActionDropdown label={label} position={position} items={items} onClose={close} loading={loading}
      aboveBrowser triggerRef={triggerRef} initialFocusRef={searchRef} openUpward origin="bottom-left" minWidth={0}
      className="flex max-h-[min(560px,calc(100vh-16px))] w-[min(320px,calc(100vw-16px))] flex-col p-2">
      {children}
    </ActionDropdown>
  );
}
