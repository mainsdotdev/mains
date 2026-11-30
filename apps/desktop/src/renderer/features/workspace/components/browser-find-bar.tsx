import { useEffect, useRef } from "react";
import { Button, Input, Text } from "@/components/ui";
import { ArrowUp, Close, Search } from "@/components/ui/icons";

interface BrowserFindBarProps {
  query: string;
  activeMatchOrdinal: number;
  matches: number;
  onQueryChange: (query: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function BrowserFindBar({
  query,
  activeMatchOrdinal,
  matches,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
}: BrowserFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div className="flex items-center gap-1.5 border-b border-primary-200/50 px-2 py-1.5 dark:border-primary-800/50">
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-primary-400" />
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (event.shiftKey) onPrevious();
              else onNext();
            } else if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder="Find in page"
          aria-label="Find in page"
          className="rounded-lg bg-primary-100 py-1 pl-7 pr-2 text-xs dark:bg-primary-900"
        />
      </div>
      <Text
        as="span"
        size="xxs"
        tone="subtle"
        className="w-8 shrink-0 text-right tabular-nums"
      >
        {query ? `${activeMatchOrdinal}/${matches}` : "0/0"}
      </Text>
      <Button
        variant="icon" iconSize="sm"
        onClick={onPrevious}
        disabled={!query || matches === 0}
        tooltip="Previous match"
        tooltipShortcut="⇧↵"
        tooltipPosition="top"
        aria-label="Previous match"
      >
        <ArrowUp className="size-3.5 -rotate-90" />
      </Button>
      <Button
        variant="icon" iconSize="sm"
        onClick={onNext}
        disabled={!query || matches === 0}
        tooltip="Next match"
        tooltipShortcut="↵"
        tooltipPosition="top"
        aria-label="Next match"
      >
        <ArrowUp className="size-3.5 rotate-90" />
      </Button>
      <Button
        variant="icon" iconSize="sm"
        onClick={onClose}
        tooltip="Close find"
        tooltipShortcut="Esc"
        tooltipPosition="top-left"
        aria-label="Close find in page"
      >
        <Close className="size-3.5" />
      </Button>
    </div>
  );
}
