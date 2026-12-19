// The renderer owns every action. Only presentation data and opaque numeric
// choices cross the main-window boundary, never Electron menu templates.
export type NativeDropdownItem =
  | { separator: true }
  | { label: string; symbol?: string; submenu: NativeDropdownItem[] }
  // Optional 32px square PNG at 2x. The symbol remains the fallback.
  | { label: string; symbol?: string; iconPng?: string; choice: number; selected?: boolean };

export type NativeDropdownRequest = { id: string } & (
  | { dismiss: true }
  | { x: number; y: number; items: NativeDropdownItem[] }
);
