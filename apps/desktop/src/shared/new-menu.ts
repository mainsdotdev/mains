export type NewMenuKind = "mate" | "playbook" | "page" | "browser" | "terminal" | "chat" | "workspace";

/** Local window coordinates in CSS pixels. A null request dismisses the popover. */
export interface NewMenuRequest {
  x: number;
  y: number;
  items: NewMenuItem[];
  /** Indices into items, newest first. Category lists keep their library order. */
  recents: number[];
  /** Index of the active workspace for searches from the main menu. */
  currentWorkspace?: number;
  icons?: Partial<Record<NewMenuKind, string>>;
}

export interface NewMenuItem {
  kind: NewMenuKind;
  title: string;
  branch?: string;
  /** Workspace item index for an entry in its Chats list. */
  workspaceIndex?: number;
  create?: boolean;
  /** Small base64 PNG, like the category icons. */
  avatar?: string;
  /** The saved Atlas page icon as a small base64 PNG. */
  icon?: string;
}
