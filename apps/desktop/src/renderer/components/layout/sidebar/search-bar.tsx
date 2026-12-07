import { useId, useLayoutEffect, useRef } from "react";
import { Button, Input } from "@/components/ui";
import { Search, Close } from "@/components/ui/icons";

type SearchBarProps = {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onClear: () => void;
  searchLabel?: string;
} & (
  | { persistent: true; isExpanded?: never; onToggle?: never }
  | { persistent?: false; isExpanded: boolean; onToggle: () => void }
);

export default function SearchBar({
  persistent = false,
  isExpanded,
  searchQuery,
  onToggle,
  onSearchChange,
  onClear,
  searchLabel = "Search sidebar",
}: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasExpanded = useRef(false);
  const inputId = useId();
  const showInput = persistent || isExpanded;
  const canClear = !persistent || searchQuery.length > 0;

  useLayoutEffect(() => {
    if (persistent) return;
    if (isExpanded) {
      inputRef.current?.focus();
    } else if (wasExpanded.current) {
      buttonRef.current?.focus();
    }
    wasExpanded.current = Boolean(isExpanded);
  }, [isExpanded, persistent]);

  const clear = () => {
    onClear();
    if (persistent) inputRef.current?.focus();
  };

  return (
    <div
      className={`relative flex h-full items-center ${
        showInput ? "flex-1" : "w-auto"
      }`}
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      {showInput ? (
        <div className="relative h-full w-full">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-primary-900 dark:text-primary-100" />
          <Input
            variant="bare"
            id={inputId}
            ref={inputRef}
            type={persistent ? "search" : "text"}
            placeholder="Search"
            aria-label={searchLabel}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && canClear && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                clear();
              }
            }}
            className={`w-full h-full border-none
                        rounded-xl pl-9 pr-10 text-sm text-primary-900 dark:text-primary
                        placeholder:text-primary-500 dark:placeholder:text-primary-500
                        transition-colors duration-200 focus:outline-none
                        [&::-webkit-search-cancel-button]:hidden
                        ${persistent
                          ? "bg-primary-200/75 focus:bg-primary-200/90 dark:bg-primary-950/70 dark:focus:bg-primary-950"
                          : "bg-primary-950/5 focus:bg-primary-950/8 dark:bg-primary/5 dark:focus:bg-primary/10"}`}
          />
          {canClear && (
            <Button
              variant="icon" iconSize="lg"
              aria-label="Clear search"
              onClick={clear}
              className="absolute right-0 top-1/2 -translate-y-1/2 enabled:hover:bg-transparent dark:enabled:hover:bg-transparent"
            >
              <Close className="w-3.5 h-3.5" />
            </Button>
          )}
        </div>
      ) : (
        <Button
          variant="icon"
          iconSize="lg"
          ref={buttonRef}
          onClick={onToggle}
          tooltip={searchLabel}
          aria-label={searchLabel}
          aria-expanded={isExpanded}
          tooltipPosition="top"
        >
          <Search className="w-4 h-4" />
        </Button>
      )}
    </div>
  );
}
