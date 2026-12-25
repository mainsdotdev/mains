import type { SpaceRecord } from "./space.dto";

/** A scheduled task specifies its own mode, even if every Space defaults to another one. */
export function automationSpace(spaces: SpaceRecord[], activeId: string | null | undefined,
  task: { accountId: string; providerId: string; mode: string }) {
  const available = spaces.filter(space => space.accountId === task.accountId &&
    space.providerId === task.providerId && !space.isArchived);
  const sameMode = available.filter(space => space.mode === task.mode);
  const candidates = sameMode.length ? sameMode : available;
  const space = candidates.find(space => space.id === activeId) ?? candidates[0];
  if (!space) throw new Error(`No space is available for provider "${task.providerId}"`);
  return space;
}
