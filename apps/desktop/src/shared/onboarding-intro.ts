export const ONBOARDING_INTRO_DURATION_MS = 6000;

/** Positions in display-independent pixels relative to the temporary overlay. */
export interface OnboardingIntroTarget {
  dark: boolean;
  ink: string;
  display: { width: number; height: number };
  frame: { x: number; y: number; width: number; height: number };
  title: { x: number; y: number; width: number; text: string };
}
