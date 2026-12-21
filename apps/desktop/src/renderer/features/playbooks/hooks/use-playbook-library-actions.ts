import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { isPlaybookTask, type PlaybookSummary } from "@mains/contracts/playbooks";
import { toast } from "@/components/ui";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { playbooksApi, useCreatePlaybookMutation, useDeletePlaybookMutation, useUpdatePlaybookMutation } from "@/lib/redux/api/playbooksApi";
import { useAppDispatch } from "@/lib/redux/hooks";
import { getTransport } from "@/lib/transport";
import { draftOf, recordEdit, undoFileIds, type TabEdits } from "../lib/draft-edits";
import { attachFiles } from "../lib/files";
import { playbookHref } from "../lib/navigation";
import { duplicatePlaybook, newPlaybook, type PlaybookTemplate } from "../lib/templates";

type Pending = PlaybookTemplate | "blank" | PlaybookSummary;

export function usePlaybookLibraryActions(tabEdits: TabEdits) {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [create] = useCreatePlaybookMutation();
  const [update] = useUpdatePlaybookMutation();
  const [remove] = useDeletePlaybookMutation();
  const [busy, setBusy] = useState<Pending>();
  const pending = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function perform(key: Pending, work: (alive: () => boolean) => Promise<void>) {
    if (pending.current) return;
    const owner = getTransport();
    const alive = () => mounted.current && getTransport() === owner;
    pending.current = true;
    setBusy(key);
    try {
      await work(alive);
    } catch (error) {
      if (alive()) toast.error(errorText(error));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(undefined);
    }
  }

  const start = (template?: PlaybookTemplate, files?: File[]) => perform(template ?? "blank", async alive => {
    const draft = newPlaybook(template);
    if (files?.length) {
      const target = draft.steps.find(isPlaybookTask);
      if (!target) throw new Error("Choose a template with a Run or Mate for these files.");
      draft.steps = await attachFiles(draft.steps, { files, targetId: target.id }, alive);
      if (!alive()) return;
    }
    const result = await create(draft).unwrap();
    if (alive()) navigate(playbookHref(result.id));
  });

  // Only an explicit edit needs the full draft. Never save the grid's partial projection.
  async function fetchDraft({ id, revision }: PlaybookSummary) {
    const book = await dispatch(playbooksApi.endpoints.getPlaybook.initiate(id, { subscribe: false, forceRefetch: true })).unwrap();
    if (!book || book.revision !== revision) {
      dispatch(playbooksApi.util.invalidateTags([{ type: "Playbooks", id: "directory" }]));
      throw new Error(book ? "This playbook changed elsewhere. Try again." : "Playbook not found");
    }
    return draftOf(book);
  }

  const duplicate = (book: PlaybookSummary) => perform(book, async alive => {
    const draft = await fetchDraft(book);
    if (!alive()) return;
    const copy = await create(duplicatePlaybook(draft)).unwrap();
    if (alive()) toast.success(`Created “${copy.title}”`);
  });

  const rename = (book: PlaybookSummary, title: string) => perform(book, async alive => {
    const draft = await fetchDraft(book);
    if (!alive()) return;
    const { id, revision } = book;
    const next = { ...draft, title };
    // Renaming a background tab is an edit, including any files retained by its undo stack.
    const cached = tabEdits.get(id);
    const edits = cached?.revision === revision ? recordEdit(cached.edits, next) : undefined;
    const saved = await update({ ...next, id, revision, undoFileIds: edits ? undoFileIds(edits) : [] }).unwrap();
    if (edits && tabEdits.get(id) === cached) tabEdits.set(id, { revision: saved.revision, edits });
  });

  const deleteBook = (book: PlaybookSummary) => perform(book, async () => {
    await remove({ id: book.id, revision: book.revision }).unwrap();
  });
  return { busy, start, duplicate, rename, deleteBook };
}
