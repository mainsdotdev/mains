import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { retainPlaybookGroups, type Playbook, type PlaybookDraft } from "@mains/contracts/playbooks";
import { toast } from "@/components/ui";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { useUpdatePlaybookMutation } from "@/lib/redux/api/playbooksApi";
import { getTransport } from "@/lib/transport";
import { moveEdit, recordEdit, shareDraft, startEdits, undoFileIds, type DraftEdits, type EditDirection, type EditGroup, type TabEdits } from "../lib/draft-edits";

function draftOf(book: Playbook): PlaybookDraft {
  return { title: book.title, steps: book.steps, annotations: book.annotations ?? [], lockedIds: book.lockedIds ?? [],
    ...(book.groups && { groups: book.groups }) };
}

/** One save in flight per open editor. The next write uses the version acknowledged by the last. */
export function usePlaybookDraft(book: Playbook, tabs: TabEdits) {
  const [update] = useUpdatePlaybookMutation();
  const [edits, setEdits] = useState(() => {
    const cached = tabs.get(book.id);
    return cached?.revision === book.revision ? { ...cached.edits, group: undefined } : startEdits(draftOf(book));
  });
  const [saved, setSaved] = useState(book);
  const [dirty, setDirty] = useState(false);
  const [failure, setFailure] = useState("");
  const owner = useRef(getTransport());
  const mounted = useRef(false);
  const base = useRef(book);
  const clean = useRef(edits.present);
  const pending = useRef<DraftEdits | null>(null);
  const saving = useRef<Promise<Playbook | null> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const accept = useCallback((value: Playbook, written?: DraftEdits) => {
    base.current = value;
    if (!mounted.current) return;
    setSaved(value);
    setFailure("");
    if (!pending.current) {
      // Save acknowledgements can normalize a title or coordinates. Reuse unchanged
      // arrays (particularly pen strokes) instead of keeping a deep copy per save.
      const draft = draftOf(value);
      const next = written ? { ...written, present: shareDraft(written.present, draft) } : startEdits(draft);
      clean.current = next.present;
      tabs.set(value.id, { revision: value.revision, edits: next });
      setEdits(next);
      setDirty(false);
    }
  }, [tabs]);

  // A failed save has its own recovery controls. Stop the pending action without a second error toast.
  const flush = useCallback((): Promise<Playbook | null> => {
    clearTimeout(timer.current);
    if (saving.current) return saving.current;
    async function drain() {
      while (pending.current) {
        if (getTransport() !== owner.current) throw new Error("The active backend changed");
        const writing = pending.current;
        const value = writing.present;
        const { id, revision } = base.current;
        const response = await update({ ...value, title: value.title.trim() || "Untitled playbook", id, revision,
          undoFileIds: mounted.current ? undoFileIds(writing) : [] }).unwrap();
        if (pending.current === writing) pending.current = null;
        accept(response, writing);
      }
      return base.current;
    }
    const job = drain().catch(error => {
      if (mounted.current) setFailure(errorText(error));
      else if (getTransport() === owner.current) toast.error(`Couldn't save “${base.current.title}”. ${errorText(error)}`);
      return null;
    }).finally(() => { saving.current = null; });
    saving.current = job;
    return job;
  }, [accept, update]);

  useLayoutEffect(() => {
    const transport = owner.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      if (pending.current && getTransport() === transport) void flush();
    };
  }, [flush]);

  useLayoutEffect(() => {
    if (!pending.current && book.revision > base.current.revision) accept(book);
  }, [book, accept]);

  const queue = (next: DraftEdits) => {
    if (next === (pending.current ?? edits)) return;
    clearTimeout(timer.current);
    if (!saving.current && !failure && shareDraft(clean.current, next.present) === clean.current) {
      pending.current = null;
      accept(base.current, next);
      return;
    }
    pending.current = next;
    setEdits(next);
    setDirty(true);
    setFailure("");
    timer.current = setTimeout(() => { void flush(); }, 500);
  };
  const change = (value: PlaybookDraft, group?: EditGroup) => {
    const current = pending.current ?? edits;
    const before = current.present;
    if (value.groups?.length && (value.steps.length < before.steps.length ||
      (value.annotations?.length ?? 0) < (before.annotations?.length ?? 0))) {
      const remaining = new Set([...value.steps, ...(value.annotations ?? [])].map(item => item.id));
      value = { ...value, groups: retainPlaybookGroups(value.groups, remaining) };
    }
    queue(recordEdit(current, value, group));
  };
  const move = (direction: EditDirection) => {
    const next = moveEdit(pending.current ?? edits, direction);
    queue(next);
    return next.present;
  };

  const reload = () => {
    clearTimeout(timer.current);
    pending.current = null;
    accept(book);
  };
  return { draft: edits.present, saved, dirty, failure, change, flush, reload, move,
    canUndo: !!edits.past.length, canRedo: !!edits.future.length,
    accept: (value: Playbook) => accept(value, edits) };
}
