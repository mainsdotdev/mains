import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui";
import { AddChatQuoteContext, OpenSplitContext } from "@/components/layout/split/context";
import { canStartSideChat, openSideChat } from "@/components/layout/split/side-chat";
import type { Run } from "../types";

interface SelectedReply {
  text: string;
  bounds: DOMRect;
}

function selectedReply(transcript: HTMLElement): SelectedReply | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer;
  const reply = (start instanceof Element ? start : start.parentElement)?.closest("[data-chat-reply]");
  if (!reply || !transcript.contains(reply) || !reply.contains(range.endContainer)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const bounds = range.getBoundingClientRect();
  return bounds.height ? { text, bounds } : null;
}

export function ReplySelectionMenu({ transcript, run }: {
  transcript: RefObject<HTMLDivElement | null>;
  run: Run;
}) {
  const open = useContext(OpenSplitContext);
  const addQuote = useContext(AddChatQuoteContext);
  const [selection, setSelection] = useState<SelectedReply | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const enabled = !!addQuote;

  useEffect(() => {
    const root = transcript.current;
    if (!root || !enabled) return;
    let dragging = false;
    const dismiss = () => setSelection(null);
    const refresh = () => { if (!dragging) setSelection(selectedReply(root)); };
    const down = (event: PointerEvent) => {
      if (menu.current?.contains(event.target as Node)) return;
      dragging = true;
      dismiss();
    };
    const up = () => { dragging = false; refresh(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
    document.addEventListener("selectionchange", refresh);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.addEventListener("keydown", escape);
    root.addEventListener("scroll", dismiss, { passive: true });
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("selectionchange", refresh);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("keydown", escape);
      root.removeEventListener("scroll", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [enabled, transcript]);

  useLayoutEffect(() => {
    const node = menu.current;
    const viewport = transcript.current?.getBoundingClientRect();
    if (!node || !selection || !viewport) return;
    const { bounds } = selection;
    const { width, height } = node.getBoundingClientRect();
    const center = bounds.left + bounds.width / 2;
    const left = Math.max(8, Math.min(viewport.left, window.innerWidth - width - 8));
    const right = Math.min(window.innerWidth - 8, Math.max(viewport.right, left + width));
    node.style.left = Math.max(left, Math.min(center - width / 2, right - width)) + "px";
    const above = bounds.top - height - 6;
    node.style.top = (above >= viewport.top ? above : Math.min(bounds.bottom + 6, window.innerHeight - height - 8)) + "px";
  }, [selection, transcript]);

  if (!selection || !addQuote) return null;
  function consume() {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  }
  const action = "min-h-7 px-2.5 text-xs text-primary-950 dark:text-primary hover:bg-primary-500/15 focus-visible:bg-primary-500/15";
  return createPortal(
    <div ref={menu} role="group" aria-label="Selected text" onMouseDown={event => event.preventDefault()}
      className="button-outline fixed z-(--z-dropdown) flex select-none overflow-hidden whitespace-nowrap rounded-[10px] bg-primary shadow-md dark:bg-primary-800">
      <Button variant="bare" className={action} onClick={() => {
        consume();
        addQuote(run.sideChatParentId ?? run.id, selection.text);
      }}>Add to chat</Button>
      {open && canStartSideChat(run) && <Button variant="bare" className={action + " border-l-[0.5px] border-primary-950/10 dark:border-primary/12"}
        onClick={() => {
          consume();
          openSideChat(open, run, selection.text);
        }}>Ask in side chat</Button>}
    </div>,
    document.body,
  );
}
