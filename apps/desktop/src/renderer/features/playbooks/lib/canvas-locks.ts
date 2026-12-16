import type { PlaybookStep } from "@mains/contracts/playbooks";

/** Removing either end of a Parallel also removes the other. Keep both when
 * one is locked, without restricting the other card's position. */
export function canvasLocks(steps: PlaybookStep[], lockedIds?: string[]) {
  const locked = new Set(lockedIds);
  const protectedIds = new Set(locked);
  for (const step of steps) {
    if (step.kind === "parallel" && (locked.has(step.id) || locked.has(step.mergeId))) {
      protectedIds.add(step.id);
      protectedIds.add(step.mergeId);
    }
  }
  return { locked, protectedIds };
}

export type CanvasLocks = ReturnType<typeof canvasLocks>;

export function toggleLocks(locked: Set<string>, ids: string[]) {
  const next = new Set(locked);
  const unlock = ids.every(id => locked.has(id));
  for (const id of ids) {
    if (unlock) next.delete(id);
    else next.add(id);
  }
  return [...next];
}
