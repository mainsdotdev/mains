import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Playbook, PlaybookDraft } from "@mains/contracts/playbooks";
import { toast } from "@/components/ui";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { useUpdatePlaybookMutation } from "@/lib/redux/api/playbooksApi";
import { getTransport } from "@/lib/transport";

function draftOf(book: Playbook): PlaybookDraft {
  return { title: book.title, steps: book.steps, annotations: book.annotations };
}

/** One save in flight per open editor. The next write uses the version acknowledged by the last. */
export function usePlaybookDraft(book: Playbook) {
  const [update] = useUpdatePlaybookMutation();
  const [draft, setDraft] = useState(() => draftOf(book));
  const [saved, setSaved] = useState(book);
  const [dirty, setDirty] = useState(false);
  const [failure, setFailure] = useState("");
  const owner = useRef(getTransport());
  const mounted = useRef(false);
  const base = useRef(book);
  const pending = useRef<PlaybookDraft | null>(null);
  const saving = useRef<Promise<Playbook> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const accept = useCallback((value: Playbook) => {
    base.current = value;
    if (!mounted.current) return;
    setSaved(value);
    setFailure("");
    if (!pending.current) {
      setDraft(draftOf(value));
      setDirty(false);
    }
  }, []);

  const flush = useCallback((): Promise<Playbook> => {
    clearTimeout(timer.current);
    if (saving.current) return saving.current;
    async function drain() {
      while (pending.current) {
        if (getTransport() !== owner.current) throw new Error("The active backend changed");
        const value = pending.current;
        const { id, revision } = base.current;
        const response = await update({ ...value, title: value.title.trim() || "Untitled playbook", id, revision }).unwrap();
        if (pending.current === value) pending.current = null;
        accept(response);
      }
      return base.current;
    }
    const job = drain().catch(error => {
      if (mounted.current) setFailure(errorText(error));
      throw error;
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
      if (pending.current && getTransport() === transport) {
        void flush().catch(cause => {
          if (getTransport() === transport) toast.error(`Couldn't save “${base.current.title}”. ${errorText(cause)}`);
        });
      }
    };
  }, [flush]);

  useLayoutEffect(() => {
    if (!pending.current && book.revision > base.current.revision) accept(book);
  }, [book, accept]);

  const change = useCallback((value: PlaybookDraft) => {
    pending.current = value;
    setDraft(value);
    setDirty(true);
    setFailure("");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush().catch(() => {}); }, 500);
  }, [flush]);

  const reload = () => {
    clearTimeout(timer.current);
    pending.current = null;
    accept(book);
  };
  return { draft, saved, dirty, failure, change, flush, accept, reload };
}
