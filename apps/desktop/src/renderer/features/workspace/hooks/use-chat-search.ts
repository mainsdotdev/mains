import { useCallback, useEffect, useState } from "react";
import { CHAT_SEARCH_PAGE_SIZE, type ChatMessageSearchPage } from "@mains/contracts/search";
import { appApi } from "@/lib/transport";
import { onTransportChange } from "@/lib/transport/registry";

interface SearchPage extends ChatMessageSearchPage {
  runId: string;
  query: string;
  offset: number;
  error?: string;
}

export function useChatSearch(runId: string | null) {
  const [scope, setScope] = useState(runId);
  const [owner, setOwner] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState<SearchPage | null>(null);
  const open = !!runId && owner === runId;
  const close = useCallback(() => {
    setOwner(null);
    setQuery("");
    setIndex(0);
    setResult(null);
  }, []);

  useEffect(() => onTransportChange(close), [close]);
  if (scope !== runId) {
    setScope(runId);
    close();
  }

  const trimmed = query.trim();
  const offset = Math.floor(index / CHAT_SEARCH_PAGE_SIZE) * CHAT_SEARCH_PAGE_SIZE;
  const page = open && result?.runId === runId && result.query === trimmed && result.offset === offset ? result : null;
  useEffect(() => {
    if (!open || !runId || !trimmed || page) return;
    const request = new AbortController();
    const retire = onTransportChange(() => request.abort());
    const timer = window.setTimeout(async () => {
      if (request.signal.aborted) return;
      const key = { runId, query: trimmed, offset };
      try {
        const response = await appApi.search.chatMessages(key);
        if (request.signal.aborted) return;
        if (!response.success) throw new Error(response.error);
        if (offset && !response.data.items.length) {
          setResult(null);
          setIndex(0);
        } else setResult({ ...key, ...response.data });
      } catch (error) {
        if (!request.signal.aborted) setResult({ ...key, items: [], total: 0, error: error instanceof Error ? error.message : "Search failed" });
      }
    }, offset ? 0 : 170);
    return () => { request.abort(); retire(); window.clearTimeout(timer); };
  }, [offset, open, page, runId, trimmed]);

  return {
    open, show: () => { if (runId) setOwner(runId); }, close, query,
    change: (value: string) => {
      if (value.trim() !== trimmed) { setIndex(0); setResult(null); }
      setQuery(value);
    },
    hit: page?.items[index - offset],
    ordinal: page?.items[index - offset] ? index + 1 : 0,
    total: page?.total ?? 0,
    status: !trimmed ? "" : !page ? "Searching…" : page.error ? "Search failed" :
      page.total ? `${index + 1}/${page.total} matches` : "No matches",
    error: page?.error,
    retry: () => setResult(null),
    move: (step: number) => {
      if (page?.total) setIndex(current => (current + step + page.total) % page.total);
    },
  };
}
