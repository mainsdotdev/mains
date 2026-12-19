export type NewMenuKind = "mate" | "playbook" | "page" | "browser" | "terminal";

/** Local window coordinates in CSS pixels. A null request dismisses the popover. */
export interface NewMenuRequest {
  x: number;
  y: number;
  items: NewMenuItem[];
  /** Indices into items, newest first. Category lists keep their library order. */
  recents: number[];
  icons?: Partial<Record<NewMenuKind, string>>;
}

export interface NewMenuItem {
  kind: NewMenuKind;
  title: string;
  create?: boolean;
  /** Small base64 PNG, like the category icons. */
  avatar?: string;
  /** The saved Atlas page icon as a small base64 PNG. */
  icon?: string;
}
