/** An editor's save. Resolves false when the draft could not be saved. */
type SaveDraft = () => Promise<boolean>;

const drafts = new Set<SaveDraft>();
/** A backend that stopped answering must not leave the restart pending forever. */
const SAVE_TIMEOUT_MS = 10_000;

/** An editor holding unsaved work registers its save. Returns the unregister. */
export function registerUnsavedDraft(save: SaveDraft): () => void {
  drafts.add(save);
  return () => { drafts.delete(save); };
}

async function saveDrafts(): Promise<boolean> {
  if (!drafts.size) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), SAVE_TIMEOUT_MS);
  });
  const saves = Promise.all([...drafts].map((save) => save()))
    .then((saved) => saved.every(Boolean), () => false);
  try { return await Promise.race([saves, timeout]); }
  finally { clearTimeout(timer); }
}

/**
 * Save open drafts, then restart into the downloaded update. The restart closes
 * the window without asking the page, so a draft that can't be saved stops it
 * here, while the user can still act on it.
 */
export async function restartToUpdate(): Promise<void> {
  if (!(await saveDrafts())) {
    throw new Error("Couldn't save your open page. Check it, then restart again.");
  }
  const result = await window.api.updates.quitAndInstall();
  if (!result?.success) throw new Error(result?.error || "Couldn't restart to update");
}
