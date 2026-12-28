import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createTranscriptPaging, TranscriptScroll, PIN_DISTANCE } from "@mains/contracts/transcript-viewport";
import type { RunEvent } from "../types";
import type { TranscriptHistory } from "./use-run-history";
import { rememberTranscriptPosition, type TranscriptViewState } from "../lib/transcript-view-state";

interface Anchor { id: string; top: number; revision: symbol }

function captureAnchor(element: HTMLDivElement, revision: symbol): Anchor | null {
  const top = element.getBoundingClientRect().top;
  const rows = element.querySelectorAll<HTMLElement>("[data-history-id]");
  // TranscriptList stacks non-overlapping rows in DOM order. Check the first
  // row for paging at the top, then bisect using the measured bottom edges.
  let first = 0, end = rows.length, rowTop = 0;
  for (let index = 0; first < end; index = Math.floor((first + end) / 2)) {
    const rect = rows[index].getBoundingClientRect();
    if (rect.bottom <= top) first = index + 1;
    else {
      end = index;
      rowTop = rect.top;
    }
  }
  const row = rows[first];
  return row ? { id: row.dataset.historyId!, top: rowTop - top, revision } : null;
}

export function useTranscriptScroll(
  runId: string,
  events: RunEvent[], visible: boolean, history?: TranscriptHistory, view?: TranscriptViewState | null,
) {
  const container = useRef<HTMLDivElement>(null);
  const [intent] = useState(() => new TranscriptScroll());
  const landed = useRef<string | null>(null);
  const [paging] = useState(() => createTranscriptPaging<Anchor>(intent));
  const offset = useRef<number | null>(null);
  const scope = useRef<string | null>(runId);
  const latestRevision = useRef(0);
  const wasVisible = useRef(false);
  const resizeFrame = useRef<number | null>(null);
  const eventRevision = useMemo(() => Symbol(String(events.length)), [events]);
  useLayoutEffect(() => {
    scope.current = visible ? runId : null;
    return () => {
      scope.current = null;
      paging.reset();
      if (resizeFrame.current !== null) cancelAnimationFrame(resizeFrame.current);
      resizeFrame.current = null;
    };
  }, [paging, runId, visible]);

  const page = useCallback(async (direction: "older" | "newer" | "latest" | "refresh") => {
    const element = container.current;
    if (!element || !history || history.loading || paging.loading || scope.current !== runId) return;
    const toLatest = direction === "latest" || (direction === "refresh" && !history.latestRevision);
    const lease = paging.begin(toLatest ? null : captureAnchor(element, eventRevision), toLatest);
    if (!lease) return;
    history.setFollowing(toLatest);
    try {
      await (direction === "older" ? history.loadOlder() : direction === "newer" ? history.loadNewer() : direction === "refresh" ? history.retry() : history.loadLatest());
    } catch {
      if (lease.current()) history.setFollowing(false);
      lease.finish(true);
    } finally {
      lease.finish();
    }
  }, [container, eventRevision, history, paging, runId]);

  const pinToTail = useCallback((source: "content" | "viewport") => {
    const element = container.current;
    if (scope.current !== runId || !intent.pinned || !element) return;
    const height = element.scrollHeight;
    // Streaming revisions and the list observer can report the same layout.
    // A viewport resize still needs an immediate pin before paint.
    if (source === "content") {
      const top = element.scrollTop;
      // scrollTop can be fractional at non-integer zoom levels.
      if (Math.abs(height - element.clientHeight - top) < 1) {
        offset.current = top;
        return;
      }
    }
    element.scrollTop = height;
    offset.current = element.scrollTop;
  }, [intent, runId]);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element || !visible) { wasVisible.current = false; return; }
    const landing = landed.current !== runId || !wasVisible.current;
    wasVisible.current = true;
    if (landing || latestRevision.current !== (history?.latestRevision ?? 0)) {
      latestRevision.current = history?.latestRevision ?? 0;
      landed.current = runId;
      const restore = landing && view?.scrollOffset != null && view.latestRevision === (history?.latestRevision ?? 0);
      if (restore ? view.followTail : !history?.historical && history?.following !== false) intent.follow();
      else intent.pause();
      paging.clearAnchor();
      if (restore && !view.followTail) element.scrollTop = view.scrollOffset!;
      else if (intent.pinned) element.scrollTop = element.scrollHeight;
      offset.current = element.scrollTop;
      if (view) rememberTranscriptPosition(view, { latestRevision: history?.latestRevision ?? 0 });
      return;
    }
    if (history?.error) paging.clearAnchor();
    const saved = paging.anchor;
    if (saved && saved.revision !== eventRevision) {
      for (const row of element.querySelectorAll<HTMLElement>("[data-history-id]")) {
        if (row.dataset.historyId !== saved.id) continue;
        element.scrollTop += row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.top;
        break;
      }
      paging.clearAnchor();
      offset.current = element.scrollTop;
    } else if (!saved) {
      pinToTail("content");
    }
  }, [container, runId, eventRevision, visible, history?.error, history?.latestRevision, history?.historical, history?.following, view, intent, paging, pinToTail]);

  // The terminal changes the viewport height even when every row stays the
  // same size. Keep the tail in view before the resized viewport is painted.
  useLayoutEffect(() => {
    const element = container.current;
    if (!visible || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => pinToTail("viewport"));
    observer.observe(element);
    return () => observer.disconnect();
  }, [pinToTail, visible]);

  const onResize = useCallback(() => {
    if (scope.current !== runId || resizeFrame.current !== null) return;
    resizeFrame.current = requestAnimationFrame(() => {
      resizeFrame.current = null;
      pinToTail("content");
    });
  }, [pinToTail, runId]);

  const onScroll = useCallback(() => {
    const element = container.current;
    if (!element || paging.loading || landed.current !== runId || scope.current !== runId) return;
    const top = element.scrollTop;
    const movement = offset.current === null ? 0 : top - offset.current;
    offset.current = top;
    if (Math.abs(movement) < 1) return;
    const atEnd = element.scrollHeight - element.clientHeight - top < PIN_DISTANCE;
    if (atEnd && !history?.hasNewer) intent.follow(); else intent.pause();
    if (view) rememberTranscriptPosition(view, { scrollOffset: top, followTail: intent.pinned });
    history?.setFollowing(intent.pinned);
    if (movement < 0 && top < 200 && !atEnd && history?.hasOlder) void page("older");
    else if (movement > 0 && atEnd && history?.hasNewer) void page("newer");
  }, [container, runId, history, page, view, intent, paging]);
  const landOnMessage = useCallback((target: DOMRect) => {
    const element = container.current;
    if (!element || scope.current !== runId) return;
    intent.pause();
    paging.clearAnchor();
    element.scrollTop += target.top - element.getBoundingClientRect().top - element.clientHeight / 3;
    offset.current = element.scrollTop;
    if (view) rememberTranscriptPosition(view, { scrollOffset: element.scrollTop, followTail: false });
    history?.setFollowing(false);
  }, [history, intent, paging, runId, view]);

  return { container, onScroll, page, onResize, landOnMessage };
}
