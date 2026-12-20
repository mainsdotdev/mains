// The renderer owns every action. Only presentation data and opaque numeric
// choices cross the main-window boundary, never Electron menu templates.
export type NativeDropdownItem =
  | { separator: true }
  | ({
      label: string;
      sublabel?: string;
      symbol?: string;
      // Optional 32px square PNG at 2x. The symbol remains the fallback.
      iconPng?: string;
    } & (
      | { submenu: NativeDropdownItem[] }
      | { choice: number; selected?: boolean; disabled?: boolean }
    ));

export type NativeDropdownRequest = { id: string } & (
  | { dismiss: true }
  | {
      x: number;
      y: number;
      /** Estimated width in AppKit points when x anchors the right edge. */
      rightAlignedWidth?: number;
      openUpward?: boolean;
      items: NativeDropdownItem[];
    }
);

export function nativeDropdownText(text: string) {
  const title = text.replace(/[\r\n\t]+/g, " ").trim();
  return title.length > 64 ? title.slice(0, 63) + "…" : title;
}
