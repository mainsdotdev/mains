/** Stable identities; display names and slugs may be edited or duplicated. */
export const SEEDED_SPACE_IDS = ["claude", "codex", "cursor", "opencode", "antigravity", "pi"] as const;
/** Old databases and sync records still refer to retired built-in spaces. */
export const FIXED_SPACE_IDS: readonly string[] = [...SEEDED_SPACE_IDS, "copilot"];
export type SeededSpaceId = (typeof SEEDED_SPACE_IDS)[number];
export function isSeededSpaceId(id: string): id is SeededSpaceId {
  return (SEEDED_SPACE_IDS as readonly string[]).includes(id);
}

export interface OnboardingSpaceSelection {
  providerSpaces: Partial<Record<SeededSpaceId, string>>;
  enableWorktrees: boolean;
  notifyOnRunComplete: boolean;
}
