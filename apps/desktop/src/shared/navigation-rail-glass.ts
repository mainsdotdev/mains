export interface NavigationRailGlassFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Transparent PNG of the rail's controls. AppKit draws the background. */
  controls: string;
}
