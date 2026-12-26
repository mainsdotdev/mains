import { useLayoutEffect, useRef, type RefObject } from "react";
import { Button, Input, Text } from "@/components/ui";
import { ArrowUp, Close, Search } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

interface BrowserFindBarProps {
  inputRef?: RefObject<HTMLInputElement | null>;
  query: string;
  activeMatchOrdinal: number;
  matches: number;
  label?: string;
  status?: string;
  maxLength?: number;
  className?: string;
  onQueryChange: (query: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function BrowserFindBar({
  inputRef: externalRef,
  query,
  activeMatchOrdinal,
  matches,
  label = "Find in page",
  status,
  maxLength,
  className,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
}: BrowserFindBarProps) {
  const localRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef ?? localRef;

  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [inputRef]);

  return (
    <div className={cn("flex items-center gap-1.5 border-b border-primary-200/50 px-2 py-1.5 dark:border-primary-800/50", className)}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-primary-400" />
        <Input
          ref={inputRef}
          value={query}
          maxLength={maxLength}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (event.shiftKey) onPrevious();
              else onNext();
            }
          }}
          placeholder={label}
          aria-label={label}
          className="rounded-lg bg-primary-100 py-1 pl-7 pr-2 text-xs dark:bg-primary-900"
        />
      </div>
      <Text
        as="span"
        size="xxs"
        tone="subtle"
        aria-live="polite"
        className="shrink-0 text-right tabular-nums"
      >
        {status ?? (query ? `${activeMatchOrdinal}/${matches}` : "0/0")}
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
        aria-label={`Close ${label.toLowerCase()}`}
      >
        <Close className="size-3.5" />
      </Button>
    </div>
  );
}
