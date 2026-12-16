import { cn } from "@/lib/cn";
import { Button } from "./button";
import { Grid, List } from "./icons";

export function LibraryLayoutToggle({ grid, onChange, className }: {
  grid: boolean;
  onChange(grid: boolean): void;
  className?: string;
}) {
  return <div className={cn("flex items-center gap-1", className)} role="group" aria-label="Library layout">
    {[true, false].map(value => (
      <Button
        variant="icon"
        key={String(value)}
        aria-label={value ? "Grid view" : "List view"}
        aria-pressed={grid === value}
        className={cn("flex size-8 items-center justify-center focus-visible:ring-2 focus-visible:ring-accent/40",
          grid === value
            ? "bg-primary-200 text-primary-900 dark:bg-primary-800 dark:text-primary-100"
            : "text-primary-500 hover:bg-primary-100 dark:hover:bg-primary-900")}
        onClick={() => onChange(value)}
      >
        {value ? <Grid className="size-4" /> : <List className="size-4" />}
      </Button>
    ))}
  </div>;
}
