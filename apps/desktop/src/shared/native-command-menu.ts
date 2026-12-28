export type NativeCommandMenuTone = "neutral" | "blue" | "purple" | "amber";

/** What a chat row reports; colors its `meta` text. */
export type NativeCommandMenuStatus = "waiting" | "running" | "failed";

export interface NativeCommandMenuItemAction {
  id: string;
  title: string;
  symbol: string;
  iconPng?: string;
  dismiss?: boolean;
}

export type NativeCommandMenuRow =
  | { heading: string }
  | {
      id: string;
      title: string;
      subtitle?: string | null;
      detail?: string | null;
      meta?: string;
      status?: NativeCommandMenuStatus;
      shortcut?: string;
      symbol: string;
      iconPng?: string;
      badgePng?: string;
      iconLabel?: string;
      tone?: NativeCommandMenuTone;
      actions?: NativeCommandMenuItemAction[];
    };

export interface NativeCommandMenuSnapshot {
  revision: number;
  rows: NativeCommandMenuRow[];
  busy: boolean;
  searchError: boolean;
}

export type NativeCommandMenuRequest = { session: number } & (
  | { kind: "open"; snapshot: NativeCommandMenuSnapshot; logo?: string }
  | { kind: "update"; snapshot: NativeCommandMenuSnapshot }
  | { kind: "close" }
);

export type NativeCommandMenuAction =
  | { kind: "query"; text: string; revision: number }
  | { kind: "select"; id: string; revision: number }
  | { kind: "action"; id: string; actionId: string; revision: number; dismiss?: boolean }
  | { kind: "closed" };

export type NativeCommandMenuEvent = { session: number } & NativeCommandMenuAction;
