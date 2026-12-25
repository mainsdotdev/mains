import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useStore } from "react-redux";
import { toast, type RichInputFormHandle } from "@/components/ui";
import { capabilities } from "@/lib/platform";
import type { RootState } from "@/lib/redux";
import { setDictationHintSeen } from "@/lib/redux/slices/appSettingsSlice";
import { createDictationController, type DictationController } from "../lib/dictation-controller";
import { insertDictation, type DictationAnchor } from "../lib/dictation-text";
import { dictationLanguageLabel } from "../../../../shared/dictation";

let controller: DictationController | undefined;
const getController = () => controller ??= createDictationController({
  api: () => window.api.dictation!,
  createId: () => crypto.randomUUID(),
});

/** Writes speech into one composer's draft while the user talks. */
export function useComposerDictation({ goal, onGoalChange, onSubmit, editor, draftKey, enabled }: {
  goal: string;
  onGoalChange: (value: string) => void;
  onSubmit: () => void;
  editor: RefObject<RichInputFormHandle | null>;
  /** Identifies the draft. Speech for one chat must never land in another. */
  draftKey: string;
  enabled: boolean;
}) {
  const dictation = getController();
  const owner = useId();
  const store = useStore<RootState>();
  const state = useSyncExternalStore(dictation.subscribe, dictation.getSnapshot, dictation.getSnapshot);
  const phase = state.owner === owner ? state.phase : "idle";

  /** Drafts written here that have not come back as `goal` yet. Any other value is someone else's edit. */
  const written = useRef<string[]>([]);
  const sendAfter = useRef(false);
  /** The finished draft to send, once the composer has rendered it. */
  const unsent = useRef<string | null>(null);
  /** The user took over the draft: keep it exactly as they left it. */
  const release = useCallback(() => { sendAfter.current = false; unsent.current = null; dictation.cancel(owner); }, [dictation, owner]);
  const latest = useRef({ goal, onGoalChange, onSubmit });
  useLayoutEffect(() => { latest.current = { goal, onGoalChange, onSubmit }; });

  useEffect(() => {
    const index = written.current.indexOf(goal);
    if (index >= 0) written.current.splice(0, index);
    else dictation.cancel(owner);
  }, [goal, dictation, owner]);

  // Leaving the chat, losing the composer or unmounting closes the microphone.
  useEffect(() => {
    if (!enabled) return;
    return release;
  }, [enabled, draftKey, release]);

  const sendRendered = useCallback(() => {
    if (unsent.current === null || unsent.current !== latest.current.goal) return;
    unsent.current = null;
    latest.current.onSubmit();
  }, []);
  useEffect(sendRendered, [goal, sendRendered]);

  /** The first dictation waits here until the user has read which language it uses. */
  const [hint, setHint] = useState<{ anchor: DictationAnchor; draftKey: string } | null>(null);
  const closeHint = () => { setHint(null); store.dispatch(setDictationHintSeen(true)); };

  const anchorAtCaret = (): DictationAnchor => {
    const original = latest.current.goal;
    const split = editor.current?.splitAtSelection();
    return split ? { ...split, original } : { before: original, after: "", original };
  };

  const start = (anchor: DictationAnchor) => {
    let draft = anchor.original;
    written.current = [draft];
    sendAfter.current = false;
    unsent.current = null;
    editor.current?.focus({ caret: "end" });
    dictation.start(owner, store.getState().appSettings.dictationLanguage ?? null, {
      onDownload(language) { toast(`Downloading ${dictationLanguageLabel(language)} for dictation…`); },
      onText(text) {
        const next = insertDictation(anchor, text);
        if (next === draft) return;
        draft = next;
        written.current.push(next);
        latest.current.onGoalChange(next);
      },
      onEnd(error) {
        if (error) toast.error(error);
        else if (sendAfter.current && draft.trim()) {
          unsent.current = draft;
          sendRendered();
        }
        sendAfter.current = false;
      },
    });
  };

  return {
    available: capabilities.dictation,
    phase,
    progress: state.progress,
    /** Another composer holds the microphone. */
    busy: state.owner !== null && state.owner !== owner,
    onLevel: dictation.onLevel,
    toggle: () => {
      if (phase !== "idle") { dictation.stop(owner); return; }
      const anchor = anchorAtCaret();
      const { dictationLanguage, dictationHintSeen } = store.getState().appSettings;
      if (dictationLanguage || dictationHintSeen) start(anchor);
      else setHint({ anchor, draftKey });
    },
    /** Set while the language hint is open. */
    hint: enabled && hint?.draftKey === draftKey ? {
      onStart: () => {
        closeHint();
        // Opening the alert moves the selection, so use the caret from the click.
        start(hint.anchor.original === latest.current.goal ? hint.anchor : anchorAtCaret());
      },
      onDismiss: closeHint,
    } : null,
    /** Wait for the last words, then send. */
    submit: () => { sendAfter.current = true; dictation.stop(owner); },
    release,
    /** A voice call needs the microphone, whichever composer holds it. */
    closeMicrophone: () => { if (state.owner) dictation.cancel(state.owner); },
  };
}

export type ComposerDictation = ReturnType<typeof useComposerDictation>;
