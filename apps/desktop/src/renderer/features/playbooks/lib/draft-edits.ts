import { copyWithStructuralSharing } from "@reduxjs/toolkit/query";
import { isPlaybookFile, PLAYBOOK_EDIT_LIMIT, type Playbook, type PlaybookDraft } from "@mains/contracts/playbooks";

/** A gesture or a single field edit can produce many intermediate drafts. */
export type EditGroup = symbol | "measure";
export type EditDirection = "undo" | "redo";
export interface DraftEdits {
  past: PlaybookDraft[];
  present: PlaybookDraft;
  future: PlaybookDraft[];
  group?: EditGroup;
}

export type TabEdits = Map<string, { revision: number; edits: DraftEdits }>;

export function draftOf(book: Playbook): PlaybookDraft {
  return { title: book.title, steps: book.steps, annotations: book.annotations ?? [], lockedIds: book.lockedIds ?? [],
    ...(book.groups && { groups: book.groups }) };
}

export function startEdits(present: PlaybookDraft): DraftEdits {
  return { past: [], present, future: [] };
}

export function shareDraft(before: PlaybookDraft, next: PlaybookDraft) {
  // After a deletion, comparing arrays by index could copy every subsequent
  // drawing's points. These edits already preserve the untouched objects.
  if (before.steps.length !== next.steps.length || before.annotations?.length !== next.annotations?.length) return next;
  return copyWithStructuralSharing(before, next);
}

export function recordEdit(edits: DraftEdits, next: PlaybookDraft, group?: EditGroup): DraftEdits {
  const present = shareDraft(edits.present, next);
  if (present === edits.present) return edits;
  // Auto-growing a text box is part of the edit that caused the wrapping.
  if (group === "measure") return { ...edits, present };
  if (group && group === edits.group) {
    const previous = edits.past.at(-1);
    // The pointer returned to its origin or the user cancelled a rename.
    if (previous && shareDraft(previous, present) === previous) {
      return { ...edits, past: edits.past.slice(0, -1), present: previous, group: undefined };
    }
    return { ...edits, present };
  }
  return { past: [...edits.past, edits.present].slice(-PLAYBOOK_EDIT_LIMIT), present, future: [], group };
}

export function moveEdit(edits: DraftEdits, direction: EditDirection): DraftEdits {
  const { past, present, future } = edits;
  if (direction === "undo") {
    return past.length ? { past: past.slice(0, -1), present: past[past.length - 1], future: [...future, present] } : edits;
  }
  return future.length ? { past: [...past, present], present: future[future.length - 1], future: future.slice(0, -1) } : edits;
}

// Only file IDs cross the wire. Bytes stay on the owning backend.
export function undoFileIds({ past, present, future }: DraftEdits) {
  const ids = new Set<string>();
  for (const draft of [...past, ...future]) {
    for (const step of draft.steps) if (isPlaybookFile(step)) ids.add(step.fileId);
  }
  for (const step of present.steps) if (isPlaybookFile(step)) ids.delete(step.fileId);
  return [...ids];
}
