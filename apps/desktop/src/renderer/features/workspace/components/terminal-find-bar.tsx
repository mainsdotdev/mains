import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import { useThemeTokens } from "@/hooks/use-theme-tokens";
import { BrowserFindBar } from "./browser-find-bar";

const HIGHLIGHT_LIMIT = 1000;
const EMPTY_RESULT = { resultIndex: -1, resultCount: 0 };

export function TerminalFindBar({ terminal, inputRef, onSelectionChange, onClose }: {
  terminal: Terminal;
  inputRef: RefObject<HTMLInputElement | null>;
  onSelectionChange: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [{ resultIndex, resultCount }, setResults] = useState(EMPTY_RESULT);
  const search = useRef<SearchAddon | null>(null);
  const colors = useThemeTokens(["--color-accent", "--color-warning"]);

  const stopSearch = useCallback(() => {
    if (!search.current) return;
    search.current.dispose();
    search.current = null;
    terminal.clearSelection();
  }, [terminal]);

  useEffect(() => {
    // xterm re-selects a match after each burst of output. Stop that work as
    // soon as the user starts their own selection, including any pending timer.
    const element = terminal.element;
    function manualSelection(event: PointerEvent) {
      if (event.button !== 0 || !search.current) return;
      stopSearch();
      setResults(result => ({ ...result, resultIndex: -1 }));
    }
    element?.addEventListener("pointerdown", manualSelection, true);
    return () => {
      element?.removeEventListener("pointerdown", manualSelection, true);
      stopSearch();
    };
  }, [terminal, stopSearch]);

  function find(value: string, direction: "incremental" | "next" | "previous") {
    if (!value) {
      stopSearch();
      setResults(EMPTY_RESULT);
      return;
    }
    if (!search.current) {
      const addon = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT });
      terminal.loadAddon(addon);
      addon.onDidChangeResults(result => {
        setResults(result);
        // xterm can skip its selection event when a cleared match is
        // selected again at the same coordinates, e.g. after a resize.
        onSelectionChange();
      });
      search.current = addon;
    }
    const decorations = {
      matchBorder: colors["--color-warning"],
      matchOverviewRuler: colors["--color-warning"],
      activeMatchBorder: colors["--color-accent"],
      activeMatchColorOverviewRuler: colors["--color-accent"],
    };
    if (direction === "previous") search.current.findPrevious(value, { decorations });
    else search.current.findNext(value, { decorations, incremental: direction === "incremental" });
  }

  const matches = resultCount === HIGHLIGHT_LIMIT ? `${resultCount}+` : resultCount;
  return <BrowserFindBar label="Find in terminal" inputRef={inputRef} className="shrink-0"
    query={query} matches={resultCount} activeMatchOrdinal={resultIndex + 1}
    status={resultCount ? `${resultIndex < 0 ? "–" : resultIndex + 1}/${matches}` : undefined}
    onQueryChange={value => { setQuery(value); find(value, "incremental"); }}
    onPrevious={() => find(query, "previous")} onNext={() => find(query, "next")} onClose={onClose} />;
}
