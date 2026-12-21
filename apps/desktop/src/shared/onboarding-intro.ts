/** Positions in display-independent pixels relative to the temporary overlay. */
export interface OnboardingIntroTarget {
  dark: boolean;
  surface: string;
  ink: string;
  display: { width: number; height: number };
  frame: { x: number; y: number; width: number; height: number };
  mark: { x: number; y: number; width: number };
}
